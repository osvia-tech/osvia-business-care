import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { bootstrap, startServer } from "./helpers.js";

let env;
let ctx;

before(async () => {
  env = await startServer();
  ctx = await bootstrap(env.base);
});

after(async () => {
  await env.close();
});

async function makeRoom(organizationId, prefix = "Alpha") {
  const property = await ctx.admin.post("/api/properties", { organizationId, name: `${prefix} Business Centre`, propertyType: "commercial", address: "Kampala" });
  assert.equal(property.status, 201);
  const building = await ctx.admin.post("/api/properties/buildings", { propertyId: property.data.id, name: "Main building" });
  const floor = await ctx.admin.post("/api/properties/floors", { buildingId: building.data.id, name: "Ground", floorNumber: 0 });
  const unit = await ctx.admin.post("/api/properties/units", { floorId: floor.data.id, unitNumber: "G-01", unitType: "office" });
  const room = await ctx.admin.post("/api/properties/rooms", { unitId: unit.data.id, name: "Plant room", roomType: "plant" });
  for (const response of [building, floor, unit, room]) assert.equal(response.status, 201);
  return { property: property.data, building: building.data, floor: floor.data, unit: unit.data, room: room.data };
}

describe("Property & Facilities hierarchy", () => {
  test("stores a full hierarchy and returns nested location inventory", async () => {
    const place = await makeRoom(ctx.orgA);
    const device = (await ctx.admin.post("/api/devices", { organizationId: ctx.orgA, name: "Plant monitoring gateway", assetTag: "GW-01" })).data.device;
    const asset = await ctx.admin.post("/api/properties/assets", {
      roomId: place.room.id,
      deviceId: device.id,
      name: "Chiller pump",
      category: "hvac",
      assetTag: "FAC-001",
      condition: "good",
      operationalStatus: "in_service",
    });
    assert.equal(asset.status, 201);

    const tree = await ctx.admin.get(`/api/properties?organizationId=${ctx.orgA}`);
    assert.equal(tree.status, 200);
    assert.equal(tree.data.items.length, 1);
    const property = tree.data.items[0];
    assert.equal(property.name, "Alpha Business Centre");
    const room = property.buildings[0].floors[0].units[0].rooms[0];
    assert.equal(room.name, "Plant room");
    assert.equal(room.assets[0].name, "Chiller pump");
    assert.equal(room.assets[0].deviceName, "Plant monitoring gateway");

    const listed = await ctx.admin.get(`/api/properties/assets?organizationId=${ctx.orgA}`);
    assert.equal(listed.data.items[0].location, "Alpha Business Centre / Main building / Ground / Unit G-01 / Plant room");
    assert.equal(listed.data.items[0].deviceId, device.id);
    const search = await ctx.admin.get(`/api/properties/assets?organizationId=${ctx.orgA}&q=Chiller&limit=1`);
    assert.equal(search.data.total, 1);
    assert.equal(search.data.items.length, 1);
    assert.equal(search.data.pageSize, 1);
    await ctx.admin.patch(`/api/properties/assets/${asset.data.id}`, { active: false });
    const archived = await ctx.admin.get(`/api/properties/assets?organizationId=${ctx.orgA}&active=archived&q=Chiller`);
    assert.equal(archived.data.total, 1);
    const active = await ctx.admin.get(`/api/properties/assets?organizationId=${ctx.orgA}&active=active&q=Chiller`);
    assert.equal(active.data.total, 0);
  });

  test("enforces parent organization consistency and rejects invalid asset/device relationships", async () => {
    const place = await makeRoom(ctx.orgA, "Alpha Validation");
    const wrongOrgFloor = await ctx.admin.post("/api/properties/floors", { buildingId: 999999, name: "Invalid floor" });
    assert.equal(wrongOrgFloor.status, 404);
    const deviceB = (await ctx.admin.post("/api/devices", { organizationId: ctx.orgB, name: "Bravo device" })).data.device;
    const crossOrgLink = await ctx.admin.post("/api/properties/assets", { roomId: place.room.id, deviceId: deviceB.id, name: "Cross-tenant link", category: "network" });
    assert.equal(crossOrgLink.status, 400);
    const invalidCategory = await ctx.admin.post("/api/properties/assets", { roomId: place.room.id, name: "Bad category", category: "imaginary" });
    assert.equal(invalidCategory.status, 400);
  });

  test("links residents and community managers to a property and routes resident reports into Maintenance", async () => {
    const place = await makeRoom(ctx.orgA, "Alpha Resident Community");
    const resident = await ctx.admin.post("/api/properties/residents", {
      unitId: place.unit.id, name: "Alpha Resident", email: "user@alpha.test", residentType: "tenant", moveInDate: new Date().toISOString().slice(0, 10),
    });
    assert.equal(resident.status, 201);
    const manager = await ctx.admin.post("/api/properties/managers", { propertyId: place.property.id, userId: 2, role: "community_manager" });
    assert.equal(manager.status, 201);
    const directory = await ctx.admin.get(`/api/properties/residents?propertyId=${place.property.id}`);
    assert.equal(directory.data.items[0].email, "user@alpha.test");
    const myResidence = await ctx.userA.get("/api/properties/my-residence");
    assert.equal(myResidence.data.items[0].unitId, place.unit.id);
    assert.equal(myResidence.data.items[0].rooms[0].id, place.room.id);

    const issue = await ctx.userA.post("/api/tickets", {
      title: "Water leak under sink", description: "Water is leaking in the kitchen.", serviceType: "water_leak",
      propertyRoomId: place.room.id, category: "other", priority: "high", impact: "single_user",
    });
    assert.equal(issue.status, 201);
    assert.equal(issue.data.ticket.serviceType, "water_leak");
    assert.match(issue.data.ticket.propertyLocation, /Alpha Resident Community.*Plant room/);
    const noResidence = await ctx.custA.post("/api/tickets", {
      title: "Unverified issue", description: "Should not submit for another household.", serviceType: "power", propertyRoomId: place.room.id,
    });
    assert.equal(noResidence.status, 403);

    const workOrder = await ctx.tech.post("/api/maintenance/work-orders", {
      organizationId: ctx.orgA, propertyRoomId: place.room.id, title: issue.data.ticket.title,
      dueDate: new Date().toISOString().slice(0, 10), priority: "high", sourceTicketId: issue.data.ticket.id,
    });
    assert.equal(workOrder.status, 201);
    assert.equal(workOrder.data.workOrder.sourceTicketId, issue.data.ticket.id);
    const refreshed = await ctx.userA.get(`/api/tickets/${issue.data.ticket.id}`);
    assert.equal(refreshed.data.ticket.workOrderId, workOrder.data.workOrder.id);
  });

  test("facilities work orders use maintenance scheduling and completion history", async () => {
    const place = await makeRoom(ctx.orgA, "Alpha Work Orders");
    const asset = await ctx.admin.post("/api/properties/assets", { roomId: place.room.id, name: "Backup generator", category: "backup_power", condition: "fair" });
    assert.equal(asset.status, 201);

    const created = await ctx.tech.post("/api/maintenance/work-orders", {
      organizationId: ctx.orgA,
      propertyRoomId: place.room.id,
      facilityAssetId: asset.data.id,
      title: "Quarterly generator service",
      dueDate: new Date().toISOString().slice(0, 10),
      priority: "high",
      checklistItems: ["Inspect fuel system", "Test transfer switch"],
      notes: "Coordinate access with site manager.",
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.workOrder.workOrder, true);
    assert.equal(created.data.workOrder.workOrderStatus, "open");
    assert.equal(created.data.workOrder.facilityAssetName, "Backup generator");
    assert.match(created.data.workOrder.locationLabel, /Alpha Work Orders.*Plant room/);

    const schedules = await ctx.admin.get(`/api/maintenance/schedules?organizationId=${ctx.orgA}`);
    assert.ok(!schedules.data.items.some((item) => item.id === created.data.workOrder.id), "work orders do not pollute preventive schedules");
    const active = await ctx.admin.get(`/api/maintenance/work-orders?organizationId=${ctx.orgA}`);
    assert.ok(active.data.items.some((item) => item.id === created.data.workOrder.id));
    assert.equal((await ctx.admin.get(`/api/maintenance/work-orders?organizationId=${ctx.orgB}`)).data.total, 0);

    const updated = await ctx.tech.patch(`/api/maintenance/work-orders/${created.data.workOrder.id}`, { status: "in_progress", priority: "urgent" });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.workOrder.workOrderStatus, "in_progress");
    assert.equal(updated.data.workOrder.priority, "urgent");
    const filtered = await ctx.admin.get(`/api/maintenance/work-orders?organizationId=${ctx.orgA}&status=in_progress&priority=urgent&due=soon&q=generator`);
    assert.equal(filtered.data.total, 1);
    assert.equal(filtered.data.items[0].id, created.data.workOrder.id);

    const completed = await ctx.tech.post(`/api/maintenance/work-orders/${created.data.workOrder.id}/complete`, {
      summary: "Replaced fuel filter and tested transfer operation.",
      verificationStatus: "verified",
      verificationNote: "Generator started and transfer switch test passed.",
      performedAt: new Date().toISOString().slice(0, 10),
      minutesSpent: 55,
      checklistItems: [
        { result: "passed", note: "Filter replaced; no leaks seen." },
        { result: "passed", note: "Transfer test completed." },
      ],
    });
    assert.equal(completed.status, 200);
    assert.equal(completed.data.workOrder.workOrderStatus, "completed");
    assert.equal(completed.data.workOrder.active, false);
    const records = await ctx.custA.get("/api/maintenance/records");
    const record = records.data.items.find((item) => item.summary === "Replaced fuel filter and tested transfer operation.");
    assert.ok(record);
    assert.match(record.locationLabel, /Alpha Work Orders.*Plant room/);
    assert.equal(record.facilityAssetName, "Backup generator");
    assert.equal(record.checklistItems.length, 2);
    assert.equal(record.minutesSpent, null, "customer users do not receive staff time accounting");
    assert.equal((await ctx.admin.get(`/api/maintenance/work-orders?organizationId=${ctx.orgA}`)).data.items.some((item) => item.id === created.data.workOrder.id), false);
  });

  test("facility APIs are staff-only and hierarchy is tenant-scoped for staff filters", async () => {
    await makeRoom(ctx.orgB, "Bravo Property");
    assert.equal((await ctx.custA.get("/api/properties")).status, 403);
    assert.equal((await ctx.custA.post("/api/properties", { organizationId: ctx.orgA, name: "Unauthorized" })).status, 403);
    const scoped = await ctx.admin.get(`/api/properties?organizationId=${ctx.orgB}`);
    assert.ok(scoped.data.items.every((item) => item.organizationId === ctx.orgB));
  });
});
