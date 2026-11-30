import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import { transaction } from "../../db.js";
import {
  assertDate, assertDateTime, assertEnum, assertId, assertText, likePattern,
  nullableText, nowIso, pageParams,
} from "../../validate.js";
import {
  CHARGE_BASES, CHARGE_STATUSES, CHARGE_TYPES, METER_UNITS, UTILITY_TYPES,
  assertOrgScope, auditWrite, money, orgFilter, parentOrg, requirePropertyStaff, sameOrgId, today, writePatch,
} from "./common.js";

function number(value, label, min = 0, max = 1_000_000_000) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new HttpError(400, `${label} must be from ${min} to ${max}.`);
  return Math.round(parsed * 100) / 100;
}

function listMeters(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { number: "m.meter_number", type: "m.utility_type", property: "p.name" }, "number");
  const filter = orgFilter(ctx.actor, ctx.url, "m.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const propertyId = ctx.url.searchParams.get("propertyId");
  if (propertyId) where.push("m.property_id = ?"), args.push(assertId(propertyId, "Property"));
  if (ctx.url.searchParams.get("active") === "active") where.push("m.active = 1");
  if (q) {
    const pattern = likePattern(q);
    where.push("(m.meter_number LIKE ? ESCAPE '\\' OR m.provider LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')");
    args.push(...Array(3).fill(pattern));
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM utility_meters m JOIN properties p ON p.id = m.property_id ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`SELECT m.*, p.name AS property_name, rm.name AS room_name FROM utility_meters m
    JOIN properties p ON p.id = m.property_id LEFT JOIN property_rooms rm ON rm.id = m.room_id
    ${clause} ORDER BY ${orderBy || "m.meter_number ASC"}, m.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => ({
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name,
    roomId: row.room_id, roomName: row.room_name || "", assetId: row.asset_id, meterNumber: row.meter_number,
    utilityType: row.utility_type, unit: row.unit, provider: row.provider || "", active: row.active === 1,
    createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  return { items, page, pageSize: limit, total };
}

function createMeter(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.body.propertyId, "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const meterNumber = assertText(ctx.body.meterNumber, "Meter number", 80);
  if (ctx.db.prepare("SELECT 1 FROM utility_meters WHERE organization_id = ? AND meter_number = ?").get(organizationId, meterNumber)) throw new HttpError(400, "That meter number is already used.");
  const roomId = ctx.body.roomId ? sameOrgId(ctx.db, "property_rooms", ctx.body.roomId, organizationId, "Room") : null;
  const assetId = ctx.body.assetId ? sameOrgId(ctx.db, "facility_assets", ctx.body.assetId, organizationId, "Asset") : null;
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO utility_meters (organization_id, property_id, room_id, asset_id, meter_number, utility_type, unit, provider, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(
    organizationId, propertyId, roomId, assetId, meterNumber,
    assertEnum(ctx.body.utilityType, UTILITY_TYPES, "utility type"),
    assertEnum(ctx.body.unit ?? "units", METER_UNITS, "meter unit"),
    nullableText(ctx.body.provider, 160, "Provider"), now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.meter.create", "utility_meter", id, organizationId, { meterNumber, propertyId });
  return reply(201, { id, organizationId });
}

function updateMeter(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM utility_meters WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Meter not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const changed = writePatch(ctx.db, "utility_meters", row, ctx.body, [
    ["meterNumber", "meter_number", (v) => assertText(v, "Meter number", 80)],
    ["utilityType", "utility_type", (v) => assertEnum(v, UTILITY_TYPES, "utility type")],
    ["unit", "unit", (v) => assertEnum(v, METER_UNITS, "meter unit")],
    ["provider", "provider", (v) => nullableText(v, 160, "Provider")],
    ["active", "active", (v) => (v === true || v === 1 || v === "1" || v === "true" || v === "on" ? 1 : 0)],
  ], ctx.actor, "property.meter.update", "utility_meter");
  return { ok: true, changed };
}

function listReadings(ctx) {
  requirePropertyStaff(ctx.actor);
  const filter = orgFilter(ctx.actor, ctx.url, "r.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const meterId = ctx.url.searchParams.get("meterId");
  if (meterId) where.push("r.meter_id = ?"), args.push(assertId(meterId, "Meter"));
  const clause = `WHERE ${where.join(" AND ")}`;
  const items = ctx.db.prepare(`SELECT r.*, m.meter_number, m.utility_type, m.unit, p.name AS property_name FROM meter_readings r
    JOIN utility_meters m ON m.id = r.meter_id JOIN properties p ON p.id = m.property_id
    ${clause} ORDER BY r.reading_at DESC LIMIT 200`).all(...args).map((row, index, all) => {
    const previous = all[index + 1]?.meter_id === row.meter_id ? all[index + 1] : null;
    return {
      id: row.id, organizationId: row.organization_id, meterId: row.meter_id, meterNumber: row.meter_number,
      utilityType: row.utility_type, unit: row.unit, propertyName: row.property_name,
      reading: row.reading, readingAt: row.reading_at, usage: previous ? Math.round((row.reading - previous.reading) * 100) / 100 : null,
      recordedBy: row.recorded_by, note: row.note || "", createdAt: row.created_at,
    };
  });
  return { items, total: items.length };
}

function createReading(ctx) {
  requirePropertyStaff(ctx.actor);
  const meter = ctx.db.prepare("SELECT * FROM utility_meters WHERE id = ?").get(assertId(ctx.body.meterId, "Meter"));
  if (!meter) throw new HttpError(404, "Meter not found.");
  assertOrgScope(ctx.actor, ctx.url, meter.organization_id);
  const reading = number(ctx.body.reading, "Reading", 0, 100_000_000);
  const readingAt = assertDateTime(ctx.body.readingAt, "Reading at");
  const latest = ctx.db.prepare("SELECT reading FROM meter_readings WHERE meter_id = ? ORDER BY reading_at DESC, id DESC LIMIT 1").get(meter.id);
  if (latest && reading < latest.reading) throw new HttpError(400, `Reading cannot be lower than the previous reading of ${latest.reading}.`);
  const now = nowIso();
  const info = ctx.db.prepare("INSERT INTO meter_readings (organization_id, meter_id, reading, reading_at, recorded_by, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(meter.organization_id, meter.id, reading, readingAt, ctx.actor.id, nullableText(ctx.body.note, 500, "Note"), now);
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.meter.reading", "meter_reading", id, meter.organization_id, { meterId: meter.id, reading });
  return reply(201, { id, organizationId: meter.organization_id, usage: latest ? Math.round((reading - latest.reading) * 100) / 100 : 0 });
}

function listCharges(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { resident: "r.name", type: "c.charge_type", due: "c.due_date", status: "c.status", amount: "c.amount_ugx" }, "due");
  const filter = orgFilter(ctx.actor, ctx.url, "c.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const propertyId = ctx.url.searchParams.get("propertyId");
  if (propertyId) where.push("c.property_id = ?"), args.push(assertId(propertyId, "Property"));
  const residentId = ctx.url.searchParams.get("residentId");
  if (residentId) where.push("c.resident_id = ?"), args.push(assertId(residentId, "Resident"));
  const status = ctx.url.searchParams.get("status");
  if (status) where.push("c.status = ?"), args.push(assertEnum(status, CHARGE_STATUSES, "charge status"));
  if (ctx.url.searchParams.get("uninvoiced") === "1") where.push("c.invoice_id IS NULL");
  const chargeType = ctx.url.searchParams.get("chargeType");
  if (chargeType) where.push("c.charge_type = ?"), args.push(assertEnum(chargeType, CHARGE_TYPES, "charge type"));
  if (ctx.url.searchParams.get("overdue") === "yes") where.push("c.status = 'issued' AND c.due_date < ?"), args.push(today());
  if (q) {
    const pattern = likePattern(q);
    where.push("(c.reference LIKE ? ESCAPE '\\' OR r.name LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')");
    args.push(...Array(3).fill(pattern));
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM property_charges c LEFT JOIN property_residents r ON r.id = c.resident_id LEFT JOIN properties p ON p.id = c.property_id ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`SELECT c.*, r.name AS resident_name, u.unit_number, p.name AS property_name, o.name AS organization_name FROM property_charges c
    LEFT JOIN property_residents r ON r.id = c.resident_id LEFT JOIN property_units u ON u.id = c.unit_id
    JOIN properties p ON p.id = c.property_id JOIN organizations o ON o.id = c.organization_id ${clause} ORDER BY ${orderBy || "c.due_date DESC"}, c.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => ({
    id: row.id, organizationId: row.organization_id, organizationName: row.organization_name, propertyId: row.property_id, propertyName: row.property_name,
    unitId: row.unit_id, unitNumber: row.unit_number || "", residentId: row.resident_id, residentName: row.resident_name || "",
    chargeType: row.charge_type, periodStart: row.period_start, periodEnd: row.period_end, amountUgx: row.amount_ugx,
    dueDate: row.due_date, basis: row.basis, status: row.status, reference: row.reference || "", notes: row.notes || "",
    overdue: row.status === "issued" && row.due_date < today(), createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  return { items, page, pageSize: limit, total };
}

function chargeFields(ctx) {
  return [
    ["propertyId", "property_id", (v) => assertId(v, "Property")],
    ["unitId", "unit_id", (v) => v ? assertId(v, "Unit") : null],
    ["residentId", "resident_id", (v) => v ? assertId(v, "Resident") : null],
    ["chargeType", "charge_type", (v) => assertEnum(v, CHARGE_TYPES, "charge type")],
    ["periodStart", "period_start", (v) => assertDate(v, "Period start")],
    ["periodEnd", "period_end", (v) => assertDate(v, "Period end")],
    ["amountUgx", "amount_ugx", (v) => money(v, "Amount")],
    ["dueDate", "due_date", (v) => assertDate(v, "Due date")],
    ["basis", "basis", (v) => assertEnum(v, CHARGE_BASES, "charge basis")],
    ["status", "status", (v) => assertEnum(v, CHARGE_STATUSES, "charge status")],
    ["reference", "reference", (v) => nullableText(v, 120, "Reference")],
    ["notes", "notes", (v) => nullableText(v, 2000, "Notes")],
  ];
}

function validateCharge(ctx, body, current = null) {
  const propertyId = assertId(body.propertyId ?? current?.property_id, "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const unitId = body.unitId !== undefined || !current ? (body.unitId ? sameOrgId(ctx.db, "property_units", body.unitId, organizationId, "Unit") : null) : current.unit_id;
  const residentId = body.residentId !== undefined || !current ? (body.residentId ? sameOrgId(ctx.db, "property_residents", body.residentId, organizationId, "Resident") : null) : current.resident_id;
  const start = assertDate(body.periodStart ?? current?.period_start, "Period start");
  const end = assertDate(body.periodEnd ?? current?.period_end, "Period end");
  if (end < start) throw new HttpError(400, "Period end must be on or after the period start.");
  return { organizationId, propertyId, unitId, residentId, start, end };
}

function createCharge(ctx) {
  requirePropertyStaff(ctx.actor);
  const target = validateCharge(ctx, ctx.body);
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO property_charges (organization_id, property_id, unit_id, resident_id, charge_type,
    period_start, period_end, amount_ugx, due_date, basis, status, reference, notes, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    target.organizationId, target.propertyId, target.unitId, target.residentId,
    assertEnum(ctx.body.chargeType, CHARGE_TYPES, "charge type"), target.start, target.end,
    money(ctx.body.amountUgx, "Amount"), assertDate(ctx.body.dueDate, "Due date"),
    assertEnum(ctx.body.basis ?? "manual", CHARGE_BASES, "charge basis"),
    assertEnum(ctx.body.status ?? "draft", CHARGE_STATUSES, "charge status"),
    nullableText(ctx.body.reference, 120, "Reference"), nullableText(ctx.body.notes, 2000, "Notes"),
    ctx.actor.id, now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.charge.create", "property_charge", id, target.organizationId, { propertyId: target.propertyId, amountUgx: ctx.body.amountUgx });
  return reply(201, { id, organizationId: target.organizationId });
}

function updateCharge(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM property_charges WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Charge not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const target = validateCharge(ctx, ctx.body, row);
  const fields = chargeFields(ctx);
  const changed = writePatch(ctx.db, "property_charges", row, { ...ctx.body, propertyId: target.propertyId, unitId: target.unitId, residentId: target.residentId }, fields, ctx.actor, "property.charge.update", "property_charge");
  return { ok: true, changed };
}

function generateCharges(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.body.propertyId, "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const chargeType = assertEnum(ctx.body.chargeType, CHARGE_TYPES, "charge type");
  const basis = assertEnum(ctx.body.basis ?? ctx.db.prepare("SELECT levy_basis FROM properties WHERE id = ?").get(propertyId).levy_basis, CHARGE_BASES, "charge basis");
  const periodStart = assertDate(ctx.body.periodStart, "Period start");
  const periodEnd = assertDate(ctx.body.periodEnd, "Period end");
  if (periodEnd < periodStart) throw new HttpError(400, "Period end must be on or after the period start.");
  const dueDate = assertDate(ctx.body.dueDate, "Due date");
  const total = money(ctx.body.amountUgx, "Amount");
  const reference = assertText(ctx.body.reference || `${chargeType.toUpperCase()}-${periodStart}-${periodEnd}`, "Reference", 120);
  if (ctx.db.prepare("SELECT 1 FROM property_charges WHERE organization_id = ? AND property_id = ? AND reference = ?").get(organizationId, propertyId, reference)) {
    throw new HttpError(400, "Charges with this reference were already generated.");
  }
  const units = ctx.db.prepare(`SELECT u.id, u.unit_number, u.unit_factor, u.floor_area_sqm, l.resident_id, l.id AS lease_id
    FROM property_units u JOIN property_floors f ON f.id = u.floor_id JOIN property_buildings b ON b.id = f.building_id
    JOIN leases l ON l.unit_id = u.id AND l.organization_id = u.organization_id AND l.status = 'active'
    WHERE u.organization_id = ? AND b.property_id = ? AND u.active = 1 GROUP BY u.id`).all(organizationId, propertyId);
  if (!units.length) throw new HttpError(400, "No active tenancies are available for this property.");
  const weights = units.map((unit) => basis === "unit_factor" ? unit.unit_factor || 1 : basis === "floor_area" ? unit.floor_area_sqm || 1 : 1);
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  if (totalWeight <= 0) throw new HttpError(400, "The selected basis has no positive values to allocate.");
  const now = nowIso();
  const created = transaction(ctx.db, () => {
    let allocated = 0;
    const ids = [];
    units.forEach((unit, index) => {
      const amount = index === units.length - 1 ? total - allocated : Math.round((total * weights[index]) / totalWeight);
      allocated += amount;
      const info = ctx.db.prepare(`INSERT INTO property_charges (organization_id, property_id, unit_id, resident_id, charge_type,
        period_start, period_end, amount_ugx, due_date, basis, status, reference, notes, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`).run(
        organizationId, propertyId, unit.id, unit.resident_id, chargeType, periodStart, periodEnd,
        amount, dueDate, basis, reference, nullableText(ctx.body.notes, 2000, "Notes"), ctx.actor.id, now, now,
      );
      ids.push(Number(info.lastInsertRowid));
    });
    auditWrite(ctx, "property.charge.generate", "property_charge", ids[0], organizationId, { chargeType, basis, reference, units: ids.length, total });
    return ids;
  });
  return reply(201, { organizationId, reference, count: created.length, ids: created });
}

function utilitySummary(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.url.searchParams.get("propertyId"), "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const meters = ctx.db.prepare("SELECT COUNT(*) AS n FROM utility_meters WHERE organization_id = ? AND property_id = ? AND active = 1").get(organizationId, propertyId).n;
  const charges = ctx.db.prepare(`SELECT status, SUM(amount_ugx) AS amount, COUNT(*) AS n FROM property_charges
    WHERE organization_id = ? AND property_id = ? GROUP BY status`).all(organizationId, propertyId);
  return {
    asOf: today(), activeMeters: meters,
    charges: Object.fromEntries(charges.map((row) => [row.status, { count: row.n, amountUgx: row.amount || 0 }])),
    arrearsUgx: charges.filter((row) => row.status === "issued").reduce((sum, row) => sum + (row.amount || 0), 0),
  };
}

export const routes = [
  ["GET", "/api/property/utilities/meters", listMeters],
  ["GET", "/api/property/utilities/readings", listReadings],
  ["GET", "/api/property/utilities/charges", listCharges],
  ["GET", "/api/property/utilities/summary", utilitySummary],
  ["POST", "/api/property/utilities/meters", createMeter],
  ["POST", "/api/property/utilities/readings", createReading],
  ["POST", "/api/property/utilities/charges", createCharge],
  ["POST", "/api/property/utilities/charges/generate", generateCharges],
  ["PATCH", "/api/property/utilities/meters/:id", updateMeter],
  ["PATCH", "/api/property/utilities/charges/:id", updateCharge],
];
