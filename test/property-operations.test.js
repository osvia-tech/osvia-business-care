import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { bootstrap, startServer } from "./helpers.js";
import { propertyReminders } from "../server/modules/property/jobs.js";

function dateAfter(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

function timeAfter(days) {
  return new Date(Date.now() + days * 86400000).toISOString();
}

function findIds(value, found = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) findIds(item, found);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (["id", "organizationId", "propertyId", "unitId", "residentId", "leaseId", "userId"].includes(key)) found.add(key);
      findIds(item, found);
    }
  }
  return found;
}

async function buildHierarchy(ctx, organizationId, residentEmail) {
  const property = await ctx.admin.post("/api/properties", {
    organizationId, name: "Operations House", propertyType: "commercial", propertyCode: "OPS-001", address: "Kampala",
  });
  assert.equal(property.status, 201);
  const building = await ctx.admin.post("/api/properties/buildings", { propertyId: property.data.id, name: "Main block" });
  const floor = await ctx.admin.post("/api/properties/floors", { buildingId: building.data.id, name: "Ground floor", floorNumber: 0 });
  const unit = await ctx.admin.post("/api/properties/units", { floorId: floor.data.id, unitNumber: "G1", unitType: "office", unitFactor: 2, floorAreaSqm: 120 });
  assert.equal(unit.status, 201);
  const room = await ctx.admin.post("/api/properties/rooms", { unitId: unit.data.id, name: "Plant room", roomType: "plant" });
  const resident = await ctx.admin.post("/api/properties/residents", {
    unitId: unit.data.id, name: "Alpha Admin", email: residentEmail, residentType: "tenant", status: "active", moveInDate: dateAfter(-30),
  });
  assert.equal(resident.status, 201);
  return {
    propertyId: property.data.id, roomId: room.data.id, unitId: unit.data.id, residentId: resident.data.id,
  };
}

describe("Property & Facilities operations", () => {
  test("records the Commuza-style workflows with org scope, audit and resident-safe reads", async () => {
    const env = await startServer();
    const ctx = await bootstrap(env.base);
    try {
      const place = await buildHierarchy(ctx, ctx.orgA, "admin@alpha.test");

      const vendor = await ctx.admin.post("/api/property/vendors", {
        organizationId: ctx.orgA, name: "Kampala Facilities Ltd", trades: "electrical, HVAC", email: "vendor@example.test",
      });
      assert.equal(vendor.status, 201);
      const contract = await ctx.admin.post("/api/property/vendors/contracts", {
        vendorId: vendor.data.id, propertyId: place.propertyId, title: "Annual maintenance", contractType: "amc",
        startDate: dateAfter(0), endDate: dateAfter(30), valueUgx: 1200000,
      });
      assert.equal(contract.status, 201);

      const lease = await ctx.admin.post("/api/property/tenancy/leases", {
        propertyId: place.propertyId, unitId: place.unitId, residentId: place.residentId, leaseNumber: "LEASE-001",
        startDate: dateAfter(-30), endDate: dateAfter(335), rentUgx: 2500000, depositUgx: 2500000, status: "active",
      });
      assert.equal(lease.status, 201);
      const occupancy = await ctx.admin.post("/api/property/tenancy/occupancy", {
        propertyId: place.propertyId, unitId: place.unitId, residentId: place.residentId, leaseId: lease.data.id,
        eventType: "move_in", effectiveDate: dateAfter(-30),
      });
      assert.equal(occupancy.status, 201);

      const plan = await ctx.admin.post("/api/property/inspections/plans", {
        organizationId: ctx.orgA, name: "Fire safety walk", category: "fire", frequency: "monthly", interval: 1,
        checklist: ["Exit routes clear", "Extinguishers serviced"],
      });
      assert.equal(plan.status, 201);
      const inspection = await ctx.admin.post(`/api/property/inspections/from-plan/${plan.data.id}`, {
        propertyId: place.propertyId, dueDate: dateAfter(2),
      });
      assert.equal(inspection.status, 201);
      const items = await ctx.admin.get(`/api/property/inspections/items?inspectionId=${inspection.data.id}`);
      assert.equal(items.status, 200);
      assert.equal(items.data.items.length, 2);
      const itemUpdate = await ctx.admin.patch(`/api/property/inspections/items/${items.data.items[0].id}`, { result: "pass", note: "Checked" });
      assert.equal(itemUpdate.status, 200);
      const finding = await ctx.admin.post(`/api/property/inspections/${inspection.data.id}/findings`, {
        title: "Exit sign loose", severity: "high", dueDate: dateAfter(7), correctiveAction: "Refit and verify",
      });
      assert.equal(finding.status, 201);

      const pass = await ctx.admin.post("/api/property/gate/passes", {
        propertyId: place.propertyId, residentId: place.residentId, visitorName: "Jane Visitor", visitorPhone: "0700000001",
        validFrom: timeAfter(-1), validUntil: timeAfter(2), purpose: "Delivery",
      });
      assert.equal(pass.status, 201);
      assert.match(pass.data.passCode, /^VIS-/);
      const gateLog = await ctx.admin.post("/api/property/gate/logs", {
        propertyId: place.propertyId, passId: pass.data.id, direction: "in", gateName: "Main gate", status: "allowed",
      });
      assert.equal(gateLog.status, 201);
      const watchlist = await ctx.admin.post("/api/property/gate/watchlist", {
        propertyId: place.propertyId, subjectName: "Restricted visitor", reason: "Previous incident", status: "active",
      });
      assert.equal(watchlist.status, 201);
      const refused = await ctx.admin.post("/api/property/gate/passes", {
        propertyId: place.propertyId, visitorName: "Restricted visitor", validFrom: timeAfter(-1), validUntil: timeAfter(2),
      });
      assert.equal(refused.data.status, "refused");
      const checkpoint = await ctx.admin.post("/api/property/gate/checkpoints", {
        propertyId: place.propertyId, name: "Rear gate", code: "REAR-1",
      });
      assert.equal(checkpoint.status, 201);
      const scan = await ctx.admin.post("/api/property/gate/scans", { checkpointId: checkpoint.data.id, note: "Patrol complete" });
      assert.equal(scan.status, 201);

      const amenity = await ctx.admin.post("/api/property/amenities", {
        propertyId: place.propertyId, name: "Boardroom", type: "meeting_room", capacity: 12, feeUgx: 50000,
      });
      assert.equal(amenity.status, 201);
      const booking = await ctx.admin.post("/api/property/amenities/bookings", {
        amenityId: amenity.data.id, residentId: place.residentId, title: "Tenant meeting",
        startsAt: timeAfter(3), endsAt: timeAfter(3.1), status: "confirmed",
      });
      assert.equal(booking.status, 201);
      const clash = await ctx.admin.post("/api/property/amenities/bookings", {
        amenityId: amenity.data.id, title: "Clashing meeting", startsAt: timeAfter(3), endsAt: timeAfter(3.1),
      });
      assert.equal(clash.status, 400);

      const document = await ctx.admin.post("/api/property/documents", {
        propertyId: place.propertyId, title: "Title deed", category: "deed", accessRole: "community", expiresAt: dateAfter(365),
      });
      assert.equal(document.status, 201);
      const meter = await ctx.admin.post("/api/property/utilities/meters", {
        propertyId: place.propertyId, roomId: place.roomId, meterNumber: "ELEC-G1", utilityType: "electricity", unit: "kwh",
      });
      assert.equal(meter.status, 201);
      const reading = await ctx.admin.post("/api/property/utilities/readings", {
        meterId: meter.data.id, reading: 1250, readingAt: timeAfter(-1),
      });
      assert.equal(reading.status, 201);
      const charge = await ctx.admin.post("/api/property/utilities/charges", {
        propertyId: place.propertyId, unitId: place.unitId, residentId: place.residentId, chargeType: "rent",
        periodStart: dateAfter(-30), periodEnd: dateAfter(0), amountUgx: 2500000, dueDate: dateAfter(-1), status: "issued", basis: "manual",
      });
      assert.equal(charge.status, 201);
      const generated = await ctx.admin.post("/api/property/utilities/charges/generate", {
        propertyId: place.propertyId, chargeType: "levy", basis: "unit_factor", periodStart: dateAfter(-30),
        periodEnd: dateAfter(0), dueDate: dateAfter(14), amountUgx: 400000, reference: "LEVY-NOV",
      });
      assert.equal(generated.status, 201);
      assert.equal(generated.data.count, 1);

      const announcement = await ctx.admin.post("/api/property/communications/announcements", {
        propertyId: place.propertyId, title: "Water service notice", body: "Supply resumes at 6pm.", audience: "all",
        priority: "important", publishAt: timeAfter(-1),
      });
      assert.equal(announcement.status, 201);

      const auditCount = env.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action LIKE 'property.%'").get().n;
      assert.ok(auditCount >= 15);

      const dashboard = await ctx.custA.get("/api/property/communications/dashboard");
      assert.equal(dashboard.status, 200);
      assert.equal(dashboard.data.propertyName, "Operations House");
      assert.equal(dashboard.data.announcements.length, 1);
      assert.deepEqual([...findIds(dashboard.data)], []);

      const customerAnnouncements = await ctx.custA.get("/api/property/communications/announcements");
      assert.equal(customerAnnouncements.status, 200);
      assert.deepEqual([...findIds(customerAnnouncements.data.items)], []);

      const denied = await ctx.custA.get("/api/property/vendors");
      assert.equal(denied.status, 403);
      const deniedWrite = await ctx.custA.post("/api/property/vendors", { organizationId: ctx.orgA, name: "Not allowed" });
      assert.equal(deniedWrite.status, 403);
      const crossOrg = await ctx.admin.post(`/api/property/vendors?organizationId=${ctx.orgA}`, {
        organizationId: ctx.orgB, name: "Wrong organization vendor",
      });
      assert.equal(crossOrg.status, 404);

      const reminders = propertyReminders(env.db);
      assert.ok(reminders > 0);
      const notificationCount = env.db.prepare("SELECT COUNT(*) AS n FROM notifications").get().n;
      assert.ok(notificationCount > 0);
    } finally {
      await env.close();
    }
  });
});
