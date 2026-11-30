import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { bootstrap, startServer } from "./helpers.js";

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

async function buildResidence(ctx, organizationId, email, propertyCode, propertyName) {
  const property = await ctx.admin.post("/api/properties", {
    organizationId, name: propertyName, propertyType: "residential", propertyCode, address: "Kampala",
  });
  assert.equal(property.status, 201);
  const building = await ctx.admin.post("/api/properties/buildings", { propertyId: property.data.id, name: "Main block" });
  const floor = await ctx.admin.post("/api/properties/floors", { buildingId: building.data.id, name: "Ground floor", floorNumber: 0 });
  const unit = await ctx.admin.post("/api/properties/units", { floorId: floor.data.id, unitNumber: "A1", unitType: "apartment", unitFactor: 1, floorAreaSqm: 80 });
  assert.equal(unit.status, 201);
  const room = await ctx.admin.post("/api/properties/rooms", { unitId: unit.data.id, name: "Living room", roomType: "living" });
  assert.equal(room.status, 201);
  const resident = await ctx.admin.post("/api/properties/residents", {
    unitId: unit.data.id, name: email.split("@")[0], email, residentType: "tenant", status: "active", moveInDate: dateAfter(-30),
  });
  assert.equal(resident.status, 201);
  return { propertyId: property.data.id, roomId: room.data.id, unitId: unit.data.id };
}

describe("Property & Facilities resident workspace", () => {
  test("staff overview and resident services stay useful, scoped and ID-free", async () => {
    const env = await startServer();
    const ctx = await bootstrap(env.base);
    try {
      const alpha = await buildResidence(ctx, ctx.orgA, "admin@alpha.test", "WS-A", "Alpha House");
      await buildResidence(ctx, ctx.orgB, "admin@bravo.test", "WS-B", "Bravo House");

      const amenity = await ctx.admin.post("/api/property/amenities", {
        propertyId: alpha.propertyId, name: "Community hall", type: "hall", capacity: 20, feeUgx: 0,
      });
      assert.equal(amenity.status, 201);
      const workOrder = await ctx.admin.post("/api/maintenance/work-orders", {
        organizationId: ctx.orgA, propertyRoomId: alpha.roomId, title: "Leaking tap", dueDate: dateAfter(-1), priority: "high",
      });
      assert.equal(workOrder.status, 201);
      const announcement = await ctx.admin.post("/api/property/communications/announcements", {
        propertyId: alpha.propertyId, title: "Water service notice", body: "Supply resumes at 6pm.",
        audience: "all", priority: "important", publishAt: timeAfter(-1),
      });
      assert.equal(announcement.status, 201);
      const document = await ctx.admin.post("/api/property/documents", {
        propertyId: alpha.propertyId, title: "Title deed", category: "deed", accessRole: "community", expiresAt: dateAfter(365),
      });
      assert.equal(document.status, 201);

      const summaryA = await ctx.admin.get(`/api/properties/summary?organizationId=${ctx.orgA}`);
      assert.equal(summaryA.status, 200);
      assert.equal(summaryA.data.counts.properties, 1);
      assert.equal(summaryA.data.counts.openWorkOrders, 1);
      assert.ok(summaryA.data.attention.workOrders.some((row) => row.reference.match(/^WO-/)));
      const summaryB = await ctx.admin.get(`/api/properties/summary?organizationId=${ctx.orgB}`);
      assert.equal(summaryB.status, 200);
      assert.equal(summaryB.data.counts.properties, 1);
      assert.equal(summaryB.data.counts.openWorkOrders, 0);

      const dashboardA = await ctx.custA.get("/api/property/communications/dashboard");
      assert.equal(dashboardA.status, 200);
      assert.equal(dashboardA.data.propertyName, "Alpha House");
      assert.equal(dashboardA.data.amenities.length, 1);
      assert.match(dashboardA.data.announcements[0].reference, /^AN-/);
      assert.deepEqual([...findIds(dashboardA.data)], []);

      const ordersA = await ctx.custA.get("/api/property/resident/work-orders");
      assert.equal(ordersA.status, 200);
      assert.equal(ordersA.data.items.length, 1);
      assert.match(ordersA.data.items[0].reference, /^WO-/);
      assert.deepEqual([...findIds(ordersA.data)], []);
      const ordersB = await ctx.custB.get("/api/property/resident/work-orders");
      assert.equal(ordersB.status, 200);
      assert.equal(ordersB.data.items.length, 0);

      const receipt = await ctx.custA.post(`/api/property/communications/announcements/receipt?reference=${dashboardA.data.announcements[0].reference}`, {});
      assert.equal(receipt.status, 200);
      assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM announcement_receipts WHERE organization_id = ?").get(ctx.orgA).n, 1);
      const crossReceipt = await ctx.custB.post(`/api/property/communications/announcements/receipt?reference=${dashboardA.data.announcements[0].reference}`, {});
      assert.equal(crossReceipt.status, 404);

      const booking = await ctx.custA.post("/api/property/amenities/requests", {
        amenityReference: dashboardA.data.amenities[0].reference, title: "Residents meeting",
        startsAt: timeAfter(2), endsAt: timeAfter(2.2),
      });
      assert.equal(booking.status, 201);
      assert.equal(booking.data.status, "requested");
      assert.match(booking.data.reference, /^BK-/);
      const pass = await ctx.custA.post("/api/property/gate/requests", {
        visitorName: "Family guest", validFrom: timeAfter(1), validUntil: timeAfter(1.1), purpose: "Visit",
      });
      assert.equal(pass.status, 201);
      assert.equal(pass.data.status, "planned");
      assert.match(pass.data.passCode, /^VIS-/);

      const dashboardAfter = await ctx.custA.get("/api/property/communications/dashboard");
      assert.equal(dashboardAfter.data.bookings.length, 1);
      assert.equal(dashboardAfter.data.passes.length, 1);

      const announcementsB = await ctx.custB.get("/api/property/communications/announcements");
      assert.equal(announcementsB.status, 200);
      assert.equal(announcementsB.data.items.length, 0);
      const documentsB = await ctx.custB.get("/api/property/documents");
      assert.equal(documentsB.status, 200);
      assert.equal(documentsB.data.items.length, 0);
      const documentsA = await ctx.custA.get("/api/property/documents");
      assert.equal(documentsA.status, 200);
      assert.equal(documentsA.data.items.length, 1);
      assert.deepEqual([...findIds(documentsA.data)], []);
    } finally {
      await env.close();
    }
  });
});
