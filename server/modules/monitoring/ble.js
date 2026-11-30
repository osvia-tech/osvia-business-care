import { requireStaff, scopeOrgId } from "../../auth.js";
import { audit, transaction } from "../../db.js";
import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import { inMaintenance, openIncident, resolveIncident } from "../../monitoring.js";
import { assertBool, assertEnum, assertInt, assertText, nowIso, nullableText, pageParams } from "../../validate.js";
import { mustOrg } from "../organizations.js";

const METRICS = [
  { key: "temperatureC", column: "temperature_c", minKey: "temp_min_c", maxKey: "temp_max_c", kind: "ble:temperature", label: "Temperature", unit: "°C", severity: "major" },
  { key: "humidityPercent", column: "humidity_percent", minKey: "humidity_min_percent", maxKey: "humidity_max_percent", kind: "ble:humidity", label: "Humidity", unit: "%", severity: "major" },
  { key: "batteryPercent", column: "battery_percent", minKey: "battery_min_percent", maxKey: null, kind: "ble:battery", label: "Battery", unit: "%", severity: "minor" },
  { key: "illuminanceLux", column: "illuminance_lux", minKey: "illuminance_min_lux", maxKey: "illuminance_max_lux", kind: "ble:illuminance", label: "Light", unit: " lx", severity: "minor" },
];

function optionalNumber(value, label, min, max) {
  if (value === undefined || value === null || value === "") return null;
  const number = typeof value === "string" ? Number(value.trim()) : value;
  if (!Number.isFinite(number) || number < min || number > max) throw new HttpError(400, `${label} must be from ${min} to ${max}.`);
  return Math.round(number * 100) / 100;
}

function thresholds(body, current = {}) {
  const tempMinC = optionalNumber(body.tempMinC ?? current.temp_min_c, "Minimum temperature", -50, 100);
  const tempMaxC = optionalNumber(body.tempMaxC ?? current.temp_max_c, "Maximum temperature", -50, 100);
  const humidityMinPercent = optionalNumber(body.humidityMinPercent ?? current.humidity_min_percent, "Minimum humidity", 0, 100);
  const humidityMaxPercent = optionalNumber(body.humidityMaxPercent ?? current.humidity_max_percent, "Maximum humidity", 0, 100);
  const batteryMinPercent = optionalNumber(body.batteryMinPercent ?? current.battery_min_percent, "Minimum battery", 0, 100);
  const illuminanceMinLux = optionalNumber(body.illuminanceMinLux ?? current.illuminance_min_lux, "Minimum light", 0, 167772.14);
  const illuminanceMaxLux = optionalNumber(body.illuminanceMaxLux ?? current.illuminance_max_lux, "Maximum light", 0, 167772.14);
  if (tempMinC !== null && tempMaxC !== null && tempMinC >= tempMaxC) throw new HttpError(400, "Maximum temperature must be higher than minimum temperature.");
  if (humidityMinPercent !== null && humidityMaxPercent !== null && humidityMinPercent >= humidityMaxPercent) throw new HttpError(400, "Maximum humidity must be higher than minimum humidity.");
  if (illuminanceMinLux !== null && illuminanceMaxLux !== null && illuminanceMinLux >= illuminanceMaxLux) throw new HttpError(400, "Maximum light must be higher than minimum light.");
  const breachReadings = body.breachReadings === undefined
    ? (current.breach_readings ?? 2)
    : assertInt(body.breachReadings, "Readings before an alert", 1, 10);
  return { tempMinC, tempMaxC, humidityMinPercent, humidityMaxPercent, batteryMinPercent, illuminanceMinLux, illuminanceMaxLux, breachReadings };
}

function autoFields(body, current = {}) {
  return {
    autoRead: body.autoRead === undefined ? (current.auto_read ?? 0) === 1 : assertBool(body.autoRead),
    autoIntervalSeconds: body.autoIntervalSeconds === undefined
      ? (current.auto_interval_seconds ?? 60)
      : assertInt(body.autoIntervalSeconds, "Automatic reading interval", 30, 86400),
  };
}

function getSensor(db, reference) {
  const value = String(reference || "").trim();
  if (!/^BS-\d{6,}$/.test(value)) throw new HttpError(404, "Not found.");
  const row = db.prepare(`
    SELECT bs.*, o.name AS organization_name FROM ble_sensors bs
    JOIN organizations o ON o.id = bs.organization_id WHERE bs.reference = ?
  `).get(value);
  if (!row) throw new HttpError(404, "Not found.");
  return row;
}

function mapReading(row) {
  return {
    recordedAt: row.recorded_at,
    temperatureC: row.temperature_c,
    humidityPercent: row.humidity_percent,
    batteryPercent: row.battery_percent,
    illuminanceLux: row.illuminance_lux,
    deviceModel: row.device_model || "",
    source: row.source || "web_bluetooth",
  };
}

function mapSensor(db, row) {
  const latest = db.prepare("SELECT * FROM ble_sensor_readings WHERE sensor_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1").get(row.id);
  const alerts = db.prepare("SELECT kind, title, severity, started_at FROM incidents WHERE ble_sensor_id = ? AND status = 'open' ORDER BY id").all(row.id);
  const age = latest ? Date.now() - Date.parse(latest.recorded_at) : null;
  const status = !row.active ? "paused" : alerts.length ? "alert" : !latest ? "unknown" : age > 15 * 60000 ? "stale" : "ok";
  return {
    reference: row.reference,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    name: row.name,
    location: row.location || "",
    active: row.active === 1,
    customerVisible: row.customer_visible === 1,
    tempMinC: row.temp_min_c,
    tempMaxC: row.temp_max_c,
    humidityMinPercent: row.humidity_min_percent,
    humidityMaxPercent: row.humidity_max_percent,
    batteryMinPercent: row.battery_min_percent,
    illuminanceMinLux: row.illuminance_min_lux,
    illuminanceMaxLux: row.illuminance_max_lux,
    breachReadings: row.breach_readings,
    autoRead: row.auto_read === 1,
    autoIntervalSeconds: row.auto_interval_seconds,
    lastReadingAt: row.last_reading_at || latest?.recorded_at || null,
    status,
    latest: latest ? mapReading(latest) : null,
    alerts: alerts.map((alert) => ({ metric: alert.kind.slice("ble:".length), title: alert.title, severity: alert.severity, startedAt: alert.started_at })),
  };
}

function formatValue(value, metric) {
  return `${Math.round(value * 100) / 100}${metric.unit}`;
}

function thresholdText(metric, sensor) {
  const parts = [];
  if (sensor[metric.minKey] !== null && sensor[metric.minKey] !== undefined) parts.push(`minimum ${formatValue(sensor[metric.minKey], metric)}`);
  if (metric.maxKey && sensor[metric.maxKey] !== null && sensor[metric.maxKey] !== undefined) parts.push(`maximum ${formatValue(sensor[metric.maxKey], metric)}`);
  return parts.join(" and ") || "configured range";
}

function breachDetail(metric, value, sensor) {
  if (value === null || value === undefined) return null;
  if (sensor[metric.minKey] !== null && sensor[metric.minKey] !== undefined && value < sensor[metric.minKey]) return `below ${formatValue(sensor[metric.minKey], metric)}`;
  if (metric.maxKey && sensor[metric.maxKey] !== null && sensor[metric.maxKey] !== undefined && value > sensor[metric.maxKey]) return `above ${formatValue(sensor[metric.maxKey], metric)}`;
  return null;
}

function evaluateThresholds(db, sensor, reading, at) {
  if (!sensor.active || inMaintenance(db, sensor.organization_id, at)) return;
  for (const metric of METRICS) {
    const value = reading[metric.key];
    if (value === null || value === undefined) continue;
    const detail = breachDetail(metric, value, sensor);
    if (detail) {
      const recent = db.prepare(`SELECT ${metric.column} AS value FROM ble_sensor_readings WHERE sensor_id = ? AND ${metric.column} IS NOT NULL ORDER BY recorded_at DESC, id DESC LIMIT ?`).all(sensor.id, sensor.breach_readings);
      const consecutive = recent.length === sensor.breach_readings && recent.every((row) => breachDetail(metric, row.value, sensor));
      if (consecutive) {
        openIncident(db, {
          organizationId: sensor.organization_id,
          bleSensorId: sensor.id,
          kind: metric.kind,
          title: `${sensor.name}: ${metric.label.toLowerCase()} ${detail}`,
          severity: metric.severity,
          customerVisible: sensor.customer_visible === 1,
          summary: `Reported ${formatValue(value, metric)}; threshold ${thresholdText(metric, sensor)}.`,
        });
      }
    } else {
      resolveIncident(db, "ble_sensor_id", sensor.id, `${metric.label} is back within range.`, metric.kind);
    }
  }
}

function listSensors({ db, actor, url }) {
  requireStaff(actor);
  const { page, limit, offset } = pageParams(url);
  const where = [];
  const args = [];
  const requested = url.searchParams.get("organizationId");
  if (requested) {
    where.push("bs.organization_id = ?");
    args.push(scopeOrgId(actor, requested));
  }
  const rows = db.prepare(`
    SELECT bs.*, o.name AS organization_name FROM ble_sensors bs
    JOIN organizations o ON o.id = bs.organization_id
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY bs.name, bs.id
  `).all(...args);
  let items = rows.map((row) => mapSensor(db, row));
  const requestedStatus = url.searchParams.get("status");
  if (requestedStatus) {
    const status = assertEnum(requestedStatus, ["ok", "alert", "stale", "unknown", "paused"], "sensor status");
    items = items.filter((sensor) => sensor.status === status);
  }
  const query = String(url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 100);
  if (query) {
    items = items.filter((sensor) => [sensor.name, sensor.reference, sensor.location, sensor.organizationName]
      .some((value) => String(value || "").toLowerCase().includes(query)));
  }
  const total = items.length;
  return { items: items.slice(offset, offset + limit), page, pageSize: limit, total };
}

function createSensor({ db, actor, body }) {
  requireStaff(actor);
  const organizationId = scopeOrgId(actor, body.organizationId);
  mustOrg(db, organizationId);
  const name = assertText(body.name, "Sensor name", 120);
  const values = thresholds(body);
  const auto = autoFields(body);
  const now = nowIso();
  const id = transaction(db, () => {
    const next = db.prepare("SELECT COALESCE(MAX(id), 0) + 1 AS n FROM ble_sensors").get().n;
    const reference = `BS-${String(next).padStart(6, "0")}`;
    const info = db.prepare(`
      INSERT INTO ble_sensors (organization_id, reference, name, location, customer_visible, active,
        temp_min_c, temp_max_c, humidity_min_percent, humidity_max_percent, battery_min_percent,
        illuminance_min_lux, illuminance_max_lux, breach_readings, auto_read, auto_interval_seconds,
        created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      organizationId, reference, name, nullableText(body.location, 160, "Location"),
      body.customerVisible === undefined ? 1 : assertBool(body.customerVisible),
      body.active === undefined ? 1 : assertBool(body.active),
      values.tempMinC, values.tempMaxC, values.humidityMinPercent, values.humidityMaxPercent, values.batteryMinPercent,
      values.illuminanceMinLux, values.illuminanceMaxLux, values.breachReadings,
      auto.autoRead ? 1 : 0, auto.autoIntervalSeconds, actor.id, now, now,
    );
    audit(db, actor.id, "ble.sensor.create", "ble_sensor", Number(info.lastInsertRowid), organizationId, {
      reference, name, autoRead: auto.autoRead, autoIntervalSeconds: auto.autoIntervalSeconds,
    }, actor.ip);
    return Number(info.lastInsertRowid);
  });
  const row = db.prepare("SELECT bs.*, o.name AS organization_name FROM ble_sensors bs JOIN organizations o ON o.id = bs.organization_id WHERE bs.id = ?").get(id);
  return reply(201, { sensor: mapSensor(db, row) });
}

function updateSensor({ db, actor, params, body }) {
  requireStaff(actor);
  const sensor = getSensor(db, params.reference);
  const name = body.name === undefined ? sensor.name : assertText(body.name, "Sensor name", 120);
  const values = thresholds(body, sensor);
  const auto = autoFields(body, sensor);
  const active = body.active === undefined ? sensor.active : assertBool(body.active);
  const customerVisible = body.customerVisible === undefined ? sensor.customer_visible : assertBool(body.customerVisible);
  transaction(db, () => {
    db.prepare(`
      UPDATE ble_sensors SET name = ?, location = ?, customer_visible = ?, active = ?,
        temp_min_c = ?, temp_max_c = ?, humidity_min_percent = ?, humidity_max_percent = ?,
        battery_min_percent = ?, illuminance_min_lux = ?, illuminance_max_lux = ?,
        breach_readings = ?, auto_read = ?, auto_interval_seconds = ?, updated_at = ? WHERE id = ?
    `).run(
      name, body.location === undefined ? sensor.location : nullableText(body.location, 160, "Location"), customerVisible, active,
      values.tempMinC, values.tempMaxC, values.humidityMinPercent, values.humidityMaxPercent, values.batteryMinPercent,
      values.illuminanceMinLux, values.illuminanceMaxLux, values.breachReadings,
      auto.autoRead ? 1 : 0, auto.autoIntervalSeconds, nowIso(), sensor.id,
    );
    if (active === 0 && sensor.active === 1) {
      for (const metric of METRICS) resolveIncident(db, "ble_sensor_id", sensor.id, "Bluetooth sensor was paused.", metric.kind);
    }
    audit(db, actor.id, "ble.sensor.update", "ble_sensor", sensor.id, sensor.organization_id, {
      reference: sensor.reference, active, autoRead: auto.autoRead, autoIntervalSeconds: auto.autoIntervalSeconds, reason: body.reason,
    }, actor.ip);
  });
  return { sensor: mapSensor(db, getSensor(db, sensor.reference)) };
}

function readingIntervalMs() {
  const value = Number(process.env.BLE_READING_MIN_INTERVAL_MS);
  return Number.isFinite(value) && value >= 0 ? value : 10000;
}

function ingestReading({ db, actor, params, body }) {
  requireStaff(actor);
  const sensor = getSensor(db, params.reference);
  if (sensor.active !== 1) throw new HttpError(400, "This Bluetooth sensor is paused.");
  const source = body.source === undefined ? "web_bluetooth" : assertEnum(body.source, ["web_bluetooth", "auto_bluetooth"], "reading source");
  const reading = {
    temperatureC: optionalNumber(body.temperatureC, "Temperature", -50, 100),
    humidityPercent: optionalNumber(body.humidityPercent, "Humidity", 0, 100),
    batteryPercent: optionalNumber(body.batteryPercent, "Battery", 0, 100),
    illuminanceLux: optionalNumber(body.illuminanceLux, "Light", 0, 167772.14),
    deviceModel: nullableText(body.deviceModel, 120, "Device model"),
  };
  if (reading.temperatureC === null && reading.humidityPercent === null && reading.batteryPercent === null && reading.illuminanceLux === null) {
    throw new HttpError(400, "The sensor did not report a supported battery, temperature, humidity, or light value.");
  }
  const at = nowIso();
  transaction(db, () => {
    const last = db.prepare("SELECT created_at FROM ble_sensor_readings WHERE sensor_id = ? ORDER BY id DESC LIMIT 1").get(sensor.id);
    if (last && Date.parse(at) - Date.parse(last.created_at) < readingIntervalMs()) {
      throw new HttpError(429, "Wait a few seconds before sending another reading.");
    }
    db.prepare(`
      INSERT INTO ble_sensor_readings (sensor_id, recorded_at, temperature_c, humidity_percent, battery_percent, illuminance_lux, device_model, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(sensor.id, at, reading.temperatureC, reading.humidityPercent, reading.batteryPercent, reading.illuminanceLux, reading.deviceModel, source, at);
    db.prepare("UPDATE ble_sensors SET last_reading_at = ?, updated_at = ? WHERE id = ?").run(at, at, sensor.id);
    audit(db, actor.id, "ble.reading", "ble_sensor", sensor.id, sensor.organization_id, {
      reference: sensor.reference,
      temperatureC: reading.temperatureC,
      humidityPercent: reading.humidityPercent,
      batteryPercent: reading.batteryPercent,
      illuminanceLux: reading.illuminanceLux,
      source,
    }, actor.ip);
    evaluateThresholds(db, sensor, reading, at);
  });
  return { reading: { ...reading, recordedAt: at, source }, sensor: mapSensor(db, getSensor(db, sensor.reference)) };
}

function listReadings({ db, actor, params, url }) {
  requireStaff(actor);
  const sensor = getSensor(db, params.reference);
  const requested = Number(url.searchParams.get("limit"));
  const limit = Number.isInteger(requested) ? Math.min(100, Math.max(1, requested)) : 50;
  const total = db.prepare("SELECT COUNT(*) AS n FROM ble_sensor_readings WHERE sensor_id = ?").get(sensor.id).n;
  const rows = db.prepare("SELECT * FROM ble_sensor_readings WHERE sensor_id = ? ORDER BY recorded_at DESC, id DESC LIMIT ?").all(sensor.id, limit);
  return { items: rows.map(mapReading), total, sensor: mapSensor(db, sensor) };
}

export const routes = [
  ["GET", "/api/monitoring/ble/sensors", listSensors],
  ["POST", "/api/monitoring/ble/sensors", createSensor],
  ["PATCH", "/api/monitoring/ble/sensors/:reference", updateSensor],
  ["GET", "/api/monitoring/ble/sensors/:reference/readings", listReadings],
  ["POST", "/api/monitoring/ble/sensors/:reference/readings", ingestReading],
];
