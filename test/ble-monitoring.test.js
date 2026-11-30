import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { bootstrap, startServer } from "./helpers.js";

let env;
let ctx;
let lightSensor;

before(async () => {
  process.env.BLE_READING_MIN_INTERVAL_MS = "0";
  env = await startServer();
  ctx = await bootstrap(env.base);
  await ctx.admin.post(`/api/organizations/${ctx.orgA}/approve`, {});
});

after(async () => {
  delete process.env.BLE_READING_MIN_INTERVAL_MS;
  await env.close();
});

describe("read-only Bluetooth sensor monitoring", () => {
  test("customers cannot use BLE APIs and staff do not see internal sensor IDs", async () => {
    const denied = await ctx.custA.get("/api/monitoring/ble/sensors");
    assert.equal(denied.status, 403);

    const created = await ctx.admin.post("/api/monitoring/ble/sensors", {
      organizationId: ctx.orgA,
      name: "Cold room sensor",
      location: "Store room",
      tempMaxC: 30,
      humidityMaxPercent: 70,
      batteryMinPercent: 20,
      breachReadings: 1,
      customerVisible: true,
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.sensor.reference, "BS-000001");
    assert.equal(created.data.sensor.id, undefined);
    assert.equal(created.data.sensor.status, "unknown");

    const empty = await ctx.admin.post(`/api/monitoring/ble/sensors/${created.data.sensor.reference}/readings`, {});
    assert.equal(empty.status, 400);
  });

  test("a reported breach opens an incident and ticket, then recovers", async () => {
    const sensors = await ctx.admin.get("/api/monitoring/ble/sensors");
    const sensor = sensors.data.items[0];
    const high = await ctx.admin.post(`/api/monitoring/ble/sensors/${sensor.reference}/readings`, {
      temperatureC: 35.5,
      humidityPercent: 50,
      batteryPercent: 80,
      deviceModel: "Environment probe",
    });
    assert.equal(high.status, 200);
    assert.equal(high.data.sensor.status, "alert");
    assert.equal(high.data.reading.deviceModel, "Environment probe");
    assert.equal(high.data.sensor.latest.humidityPercent, 50);

    const incidents = await ctx.admin.get("/api/incidents?status=open");
    const alert = incidents.data.items.find((item) => item.bleSensorId);
    assert.ok(alert, "a BLE threshold breach opens an incident");
    assert.match(alert.source, /Bluetooth sensor/);
    assert.ok(alert.ticketId, "the incident creates a ticket automatically");

    const readings = await ctx.admin.get(`/api/monitoring/ble/sensors/${sensor.reference}/readings`);
    assert.equal(readings.status, 200);
    assert.equal(readings.data.total, 1);
    assert.equal(readings.data.items[0].id, undefined);

    const normal = await ctx.admin.post(`/api/monitoring/ble/sensors/${sensor.reference}/readings`, {
      temperatureC: 25,
      humidityPercent: 50,
      batteryPercent: 80,
    });
    assert.equal(normal.status, 200);
    assert.equal(normal.data.sensor.status, "ok");

    const open = await ctx.admin.get("/api/incidents?status=open");
    assert.equal(open.data.items.some((item) => item.bleSensorId), false);
    const summary = await ctx.admin.get("/api/monitoring/summary");
    assert.equal(summary.data.bleSensors.total, 1);
    assert.equal(summary.data.bleSensors.active, 1);
    assert.equal(summary.data.bleSensors.openAlerts, 0);
  });

  test("automatic settings and Bluetooth SIG light thresholds are stored and validated", async () => {
    const created = await ctx.admin.post("/api/monitoring/ble/sensors", {
      organizationId: ctx.orgA,
      name: "Light corridor sensor",
      location: "Corridor",
      autoRead: true,
      autoIntervalSeconds: 30,
      illuminanceMinLux: 100,
      illuminanceMaxLux: 1000,
      breachReadings: 1,
    });
    assert.equal(created.status, 201);
    lightSensor = created.data.sensor;
    assert.equal(lightSensor.autoRead, true);
    assert.equal(lightSensor.autoIntervalSeconds, 30);
    assert.equal(lightSensor.illuminanceMinLux, 100);
    assert.equal(lightSensor.illuminanceMaxLux, 1000);

    const fast = await ctx.admin.post("/api/monitoring/ble/sensors", {
      organizationId: ctx.orgA,
      name: "Too fast sensor",
      autoIntervalSeconds: 10,
    });
    assert.equal(fast.status, 400);

    const badRange = await ctx.admin.patch(`/api/monitoring/ble/sensors/${lightSensor.reference}`, {
      illuminanceMinLux: 500,
      illuminanceMaxLux: 400,
    });
    assert.equal(badRange.status, 400);
  });

  test("sensor list filters, paginates, and stays organization scoped", async () => {
    const paused = await ctx.admin.post("/api/monitoring/ble/sensors", {
      organizationId: ctx.orgA,
      name: "Paused store sensor",
      active: false,
    });
    assert.equal(paused.status, 201);
    const bravo = await ctx.admin.post("/api/monitoring/ble/sensors", {
      organizationId: ctx.orgB,
      name: "Bravo sensor",
      active: false,
    });
    assert.equal(bravo.status, 201);

    const page = await ctx.admin.get(`/api/monitoring/ble/sensors?organizationId=${ctx.orgA}&status=paused&q=store&page=1&limit=1`);
    assert.equal(page.status, 200);
    assert.equal(page.data.total, 1);
    assert.equal(page.data.items.length, 1);
    assert.equal(page.data.items[0].reference, paused.data.sensor.reference);
    assert.equal(page.data.items[0].id, undefined);

    const scoped = await ctx.admin.get(`/api/monitoring/ble/sensors?organizationId=${ctx.orgB}`);
    assert.equal(scoped.data.total, 1);
    assert.equal(scoped.data.items[0].reference, bravo.data.sensor.reference);
  });

  test("automatic light readings open and resolve an incident ticket", async () => {
    const high = await ctx.admin.post(`/api/monitoring/ble/sensors/${lightSensor.reference}/readings`, {
      illuminanceLux: 1500,
      source: "auto_bluetooth",
    });
    assert.equal(high.status, 200);
    assert.equal(high.data.reading.source, "auto_bluetooth");
    assert.equal(high.data.sensor.status, "alert");
    assert.equal(high.data.sensor.latest.illuminanceLux, 1500);

    const incidents = await ctx.admin.get("/api/incidents?status=open");
    const alert = incidents.data.items.find((item) => item.bleSensorId && item.title.includes(lightSensor.name));
    assert.ok(alert, "a light threshold breach opens an incident");
    assert.equal(alert.kind, "ble:illuminance");
    assert.ok(alert.ticketId, "the light incident creates a ticket automatically");

    const normal = await ctx.admin.post(`/api/monitoring/ble/sensors/${lightSensor.reference}/readings`, {
      illuminanceLux: 500,
      source: "auto_bluetooth",
    });
    assert.equal(normal.status, 200);
    assert.equal(normal.data.sensor.status, "ok");

    const open = await ctx.admin.get("/api/incidents?status=open");
    assert.equal(open.data.items.some((item) => item.bleSensorId && item.title.includes(lightSensor.name)), false);
  });

  test("monitoring summary BLE counts follow the requested organization", async () => {
    const alphaSensors = await ctx.admin.get(`/api/monitoring/ble/sensors?organizationId=${ctx.orgA}&limit=100`);
    const bravoSensors = await ctx.admin.get(`/api/monitoring/ble/sensors?organizationId=${ctx.orgB}&limit=100`);
    const alpha = await ctx.admin.get(`/api/monitoring/summary?organizationId=${ctx.orgA}`);
    const bravo = await ctx.admin.get(`/api/monitoring/summary?organizationId=${ctx.orgB}`);

    assert.equal(alpha.status, 200);
    assert.equal(alpha.data.bleSensors.total, alphaSensors.data.total);
    assert.equal(alpha.data.bleSensors.active, alphaSensors.data.items.filter((sensor) => sensor.active).length);
    assert.equal(alpha.data.bleSensors.auto, alphaSensors.data.items.filter((sensor) => sensor.active && sensor.autoRead).length);
    assert.equal(bravo.data.bleSensors.total, bravoSensors.data.total);
    assert.equal(bravo.data.bleSensors.active, 0);
    assert.equal(bravo.data.bleSensors.auto, 0);
  });
});
