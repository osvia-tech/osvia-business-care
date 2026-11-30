import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { bootstrap, startServer } from "./helpers.js";

let env;
let ctx;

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
});
