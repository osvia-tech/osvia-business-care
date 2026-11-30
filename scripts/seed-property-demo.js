import { openDatabase, transaction } from "../server/db.js";
import { Reply } from "../server/http.js";
import { routes as organizationRoutes } from "../server/modules/organizations.js";
import { routes as propertyRoutes } from "../server/modules/property/index.js";
import { routes as maintenanceRoutes } from "../server/modules/maintenance.js";

const DEMO_ORG = "OSVIA Demo Property";
const DB_FILE = process.env.DEMO_DB || "/data/osvia.sqlite";
const APPLY = process.argv.includes("--apply") || process.env.DEMO_APPLY === "1";

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const time = (offset) => new Date(Date.now() + offset * 86400000).toISOString();

const handlers = new Map();
for (const [method, path, handler] of [...organizationRoutes, ...propertyRoutes, ...maintenanceRoutes]) {
  handlers.set(`${method} ${path}`, handler);
}

let db;
let actor;

function call(method, path, body = {}, query = {}, params = {}) {
  const handler = handlers.get(`${method} ${path}`);
  if (!handler) throw new Error(`No route handler for ${method} ${path}`);
  const url = new URL(`http://localhost${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  const result = handler({
    db, req: { method, headers: {}, url: url.pathname + url.search }, res: {}, url, params,
    services: {}, body, raw: null, actor,
  });
  return result instanceof Reply ? { status: result.status, data: result.body } : { status: 200, data: result };
}

function expect(response, label, status = 201) {
  if (response.status !== status) throw new Error(`${label} failed with ${response.status}: ${JSON.stringify(response.data)}`);
  return response.data;
}

function createProperty(organizationId, { code, name, type, units }) {
  const property = expect(call("POST", "/api/properties", {
    organizationId, name, propertyType: type, propertyCode: code, address: "Kampala",
  }), `Create ${name}`);
  const building = expect(call("POST", "/api/properties/buildings", { propertyId: property.id, name: `${name} block` }), `Building for ${name}`);
  const floor = expect(call("POST", "/api/properties/floors", { buildingId: building.id, name: "Ground floor", floorNumber: 0 }), `Floor for ${name}`);
  const places = [];
  for (const unitInfo of units) {
    const unit = expect(call("POST", "/api/properties/units", {
      floorId: floor.id, unitNumber: unitInfo.number, unitType: unitInfo.type || "apartment",
      unitFactor: unitInfo.factor || 1, floorAreaSqm: unitInfo.area || 80,
    }), `Unit ${unitInfo.number}`);
    const room = expect(call("POST", "/api/properties/rooms", {
      unitId: unit.id, name: unitInfo.room, roomType: unitInfo.roomType || "living",
    }), `Room ${unitInfo.room}`);
    places.push({ property, building, floor, unit, room });
  }
  return places;
}

function seedDemo() {
  const existing = db.prepare("SELECT id FROM organizations WHERE name = ?").get(DEMO_ORG);
  if (existing) return { organizationId: existing.id, created: false };
  const organizationId = expect(call("POST", "/api/organizations", {
    name: DEMO_ORG, contactName: "Demo Property Team", contactEmail: "property.demo@example.test",
    contactPhone: "0700000000", location: "Kampala, Uganda",
  }), "Create demo organization").organization.id;

  const homes = createProperty(organizationId, {
    code: "DEMO-RES-001", name: "Demo Residence", type: "residential",
    units: [
      { number: "A1", room: "Living room" },
      { number: "A2", room: "Kitchen", roomType: "kitchen" },
      { number: "A3", room: "Bedroom", roomType: "bedroom" },
    ],
  });
  const office = createProperty(organizationId, {
    code: "DEMO-OFF-001", name: "Demo Office Block", type: "commercial",
    units: [{ number: "G1", type: "office", room: "Server room", roomType: "plant", factor: 2, area: 120 }],
  });

  const residents = [];
  for (const [index, place] of homes.entries()) {
    residents.push(expect(call("POST", "/api/properties/residents", {
      unitId: place.unit.id, name: `Demo Resident ${index + 1}`, email: `demo.resident${index + 1}@example.test`,
      residentType: "tenant", status: "active", moveInDate: day(-45 - index),
    }), `Resident ${index + 1}`));
  }

  for (const [index, place] of homes.entries()) {
    expect(call("POST", "/api/properties/assets", {
      roomId: place.room.id, name: index === 0 ? "Water pump" : index === 1 ? "Kitchen extractor" : "Backup inverter",
      category: index === 0 ? "water" : index === 1 ? "hvac" : "backup_power",
      assetTag: `DEMO-FA-${index + 1}`, condition: index === 1 ? "fair" : "good", operationalStatus: "in_service",
    }), `Facility asset ${index + 1}`);
  }
  expect(call("POST", "/api/properties/assets", {
    roomId: office[0].room.id, name: "Server room generator", category: "backup_power",
    assetTag: "DEMO-FA-4", condition: "fair", operationalStatus: "in_service",
  }), "Office facility asset");

  const vendor = expect(call("POST", "/api/property/vendors", {
    organizationId, name: "Kampala Facilities Ltd", trades: "electrical, HVAC, plumbing", email: "vendor@example.test",
  }), "Vendor");
  expect(call("POST", "/api/property/vendors/contracts", {
    vendorId: vendor.id, propertyId: homes[0].property.id, title: "Annual maintenance",
    contractType: "amc", startDate: day(-20), endDate: day(340), valueUgx: 4800000,
  }), "Vendor contract");

  const lease = expect(call("POST", "/api/property/tenancy/leases", {
    propertyId: homes[0].property.id, unitId: homes[0].unit.id, residentId: residents[0].id,
    leaseNumber: "DEMO-LEASE-001", startDate: day(-45), endDate: day(320), rentUgx: 2500000,
    depositUgx: 2500000, status: "active",
  }), "Lease");
  expect(call("POST", "/api/property/tenancy/occupancy", {
    propertyId: homes[0].property.id, unitId: homes[0].unit.id, residentId: residents[0].id,
    leaseId: lease.id, eventType: "move_in", effectiveDate: day(-45),
  }), "Occupancy event");

  const plan = expect(call("POST", "/api/property/inspections/plans", {
    organizationId, name: "Fire and safety walk", category: "fire", frequency: "monthly", interval: 1,
    checklist: ["Exit routes clear", "Extinguishers serviced"],
  }), "Inspection plan");
  const inspection = expect(call("POST", "/api/property/inspections/from-plan/:id", {
    propertyId: homes[0].property.id, dueDate: day(12),
  }, {}, { id: plan.id }), "Inspection");
  expect(call("POST", "/api/property/inspections/:id/findings", {
    title: "Exit sign needs refitting", severity: "high", dueDate: day(4), correctiveAction: "Refit and verify the sign.",
  }, {}, { id: inspection.id }), "Inspection finding");

  const amenity = expect(call("POST", "/api/property/amenities", {
    propertyId: homes[0].property.id, name: "Community hall", type: "hall", capacity: 30, feeUgx: 50000,
  }), "Amenity");
  expect(call("POST", "/api/property/amenities/bookings", {
    amenityId: amenity.id, residentId: residents[1].id, title: "Residents meeting",
    startsAt: time(3), endsAt: time(3.1), status: "confirmed",
  }), "Amenity booking");

  const pass = expect(call("POST", "/api/property/gate/passes", {
    propertyId: homes[0].property.id, residentId: residents[0].id, visitorName: "Demo visitor",
    visitorPhone: "0700000009", validFrom: time(-1), validUntil: time(2), purpose: "Delivery",
  }), "Visitor pass");
  expect(call("POST", "/api/property/gate/logs", {
    propertyId: homes[0].property.id, passId: pass.id, direction: "in", gateName: "Main gate", status: "allowed",
  }), "Gate log");
  expect(call("POST", "/api/property/gate/checkpoints", {
    propertyId: homes[0].property.id, name: "Rear gate", code: "DEMO-REAR-1",
  }), "Gate checkpoint");

  expect(call("POST", "/api/property/documents", {
    propertyId: homes[0].property.id, title: "Title deed", category: "deed", accessRole: "community", expiresAt: day(18),
  }), "Property document");
  expect(call("POST", "/api/property/documents", {
    propertyId: office[0].property.id, title: "Fire safety policy", category: "policy", accessRole: "community", expiresAt: day(300),
  }), "Office document");

  const meter = expect(call("POST", "/api/property/utilities/meters", {
    propertyId: homes[0].property.id, roomId: homes[0].room.id, meterNumber: "DEMO-ELEC-A1",
    utilityType: "electricity", unit: "kwh",
  }), "Utility meter");
  expect(call("POST", "/api/property/utilities/readings", {
    meterId: meter.id, reading: 12840, readingAt: time(-2),
  }), "Utility reading");

  for (const [index, resident] of residents.slice(0, 2).entries()) {
    expect(call("POST", "/api/property/utilities/charges", {
      propertyId: homes[index].property.id, unitId: homes[index].unit.id, residentId: resident.id,
      chargeType: index === 0 ? "rent" : "water", periodStart: day(-35), periodEnd: day(-5),
      amountUgx: index === 0 ? 2500000 : 180000, dueDate: day(-3 - index), status: "issued", basis: "manual",
    }), `Property charge ${index + 1}`);
  }

  expect(call("POST", "/api/property/communications/announcements", {
    propertyId: homes[0].property.id, title: "Planned water interruption", body: "Water will be off on Wednesday from 09:00 to 13:00.",
    audience: "all", priority: "important", publishAt: time(-1),
  }), "Announcement");
  expect(call("POST", "/api/property/communications/announcements", {
    propertyId: office[0].property.id, title: "Server room access", body: "Please log all server room visits at the front desk.",
    audience: "all", priority: "normal", publishAt: time(-2),
  }), "Office announcement");

  const workOrders = [
    { place: homes[0], title: "Leaking kitchen tap", dueDate: day(-4), priority: "high", notes: "Reported by resident A1." },
    { place: homes[1], title: "Extractor fan noise", dueDate: day(2), priority: "normal", notes: "Inspect and service." },
    { place: office[0], title: "Generator fuel check", dueDate: day(6), priority: "normal", notes: "Routine inspection." },
  ];
  for (const order of workOrders) {
    expect(call("POST", "/api/maintenance/work-orders", {
      organizationId, propertyRoomId: order.place.room.id, title: order.title,
      dueDate: order.dueDate, priority: order.priority, notes: order.notes,
    }), `Work order: ${order.title}`);
  }

  return { organizationId, created: true };
}

if (!APPLY) {
  console.log("Dry run. Pass --apply to seed the demo organization into the selected database.");
  process.exit(0);
}

db = openDatabase(DB_FILE);
const admin = db.prepare("SELECT * FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1").get();
if (!admin) throw new Error("No active administrator exists. Run portal setup first.");
actor = {
  id: admin.id, role: admin.role, organizationId: admin.organization_id, name: admin.name,
  email: admin.email, mfaEnabled: true, mfaVerified: true, organizationStatus: "active",
  ip: "127.0.0.1", sessionId: 0,
};

const result = transaction(db, seedDemo);
console.log(result.created ? `Seeded demo property data in organization ${result.organizationId}.` : `Demo property data already exists in organization ${result.organizationId}.`);
db.close();
