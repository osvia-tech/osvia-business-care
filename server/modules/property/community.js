import { requireStaff } from "../../auth.js";
import { audit } from "../../db.js";
import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import { assertEmail, assertEnum, assertId, assertText, nullableText, nowIso, optionalDate } from "../../validate.js";
import { assertOrgScope, parentOrg, RESIDENT_STATUSES, RESIDENT_TYPES } from "./common.js";

const requireFacilityStaff = requireStaff;

function listResidents({ db, actor, url }) {
  requireFacilityStaff(actor);
  const propertyId = assertId(url.searchParams.get("propertyId"), "Property");
  const property = db.prepare("SELECT id, organization_id FROM properties WHERE id = ?").get(propertyId);
  if (!property) throw new HttpError(404, "Property not found.");
  assertOrgScope(actor, url, property.organization_id);
  const rows = db.prepare(`
    SELECT r.*, u.unit_number, f.name AS floor_name, b.name AS building_name
    FROM property_residents r JOIN property_units u ON u.id = r.unit_id
    JOIN property_floors f ON f.id = u.floor_id JOIN property_buildings b ON b.id = f.building_id
    WHERE b.property_id = ? ORDER BY u.unit_number, r.name
  `).all(propertyId);
  return { items: rows.map((row) => ({
    id: row.id, organizationId: row.organization_id, unitId: row.unit_id, unitNumber: row.unit_number,
    location: `${row.building_name} / ${row.floor_name} / Unit ${row.unit_number}`,
    name: row.name, email: row.email, phone: row.phone || "", residentType: row.resident_type,
    status: row.status, moveInDate: row.move_in_date, moveOutDate: row.move_out_date, notes: row.notes || "",
  })) };
}

function createResident({ db, actor, body }) {
  requireFacilityStaff(actor);
  const unitId = assertId(body.unitId, "Unit");
  const organizationId = parentOrg(db, "property_units", unitId, "Unit");
  const unit = db.prepare("SELECT unit_number FROM property_units WHERE id = ?").get(unitId);
  const residentType = assertEnum(body.residentType ?? "tenant", RESIDENT_TYPES, "resident type");
  const status = assertEnum(body.status ?? "active", RESIDENT_STATUSES, "resident status");
  const info = db.prepare(`INSERT INTO property_residents
    (organization_id, unit_id, name, email, phone, resident_type, status, move_in_date, move_out_date, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(organizationId, unitId, assertText(body.name, "Resident name", 120), assertEmail(body.email), nullableText(body.phone, 40, "Phone"), residentType, status,
      optionalDate(body.moveInDate, "Move-in date"), optionalDate(body.moveOutDate, "Move-out date"), nullableText(body.notes, 2000, "Notes"), nowIso(), nowIso());
  const id = Number(info.lastInsertRowid);
  audit(db, actor.id, "property.resident.create", "property_resident", id, organizationId, { unitId, unitNumber: unit.unit_number, residentType }, actor.ip);
  return reply(201, { id, organizationId, unitId });
}

function updateResident({ db, actor, params, body }) {
  requireFacilityStaff(actor);
  const row = db.prepare("SELECT * FROM property_residents WHERE id = ?").get(params.id);
  if (!row) throw new HttpError(404, "Resident not found.");
  assertOrgScope(actor, { searchParams: new URLSearchParams() }, row.organization_id);
  const status = body.status === undefined ? row.status : assertEnum(body.status, RESIDENT_STATUSES, "resident status");
  const moveOutDate = body.moveOutDate === undefined ? row.move_out_date : optionalDate(body.moveOutDate, "Move-out date");
  db.prepare("UPDATE property_residents SET status = ?, move_out_date = ?, updated_at = ? WHERE id = ?")
    .run(status, moveOutDate, nowIso(), row.id);
  audit(db, actor.id, "property.resident.update", "property_resident", row.id, row.organization_id, { status }, actor.ip);
  return { ok: true };
}

function listManagers({ db, actor, url }) {
  requireFacilityStaff(actor);
  const propertyId = assertId(url.searchParams.get("propertyId"), "Property");
  const property = db.prepare("SELECT id, organization_id FROM properties WHERE id = ?").get(propertyId);
  if (!property) throw new HttpError(404, "Property not found.");
  assertOrgScope(actor, url, property.organization_id);
  return { items: db.prepare(`SELECT m.id, m.property_id, m.user_id, m.manager_role, m.created_at, u.name, u.email, u.role
    FROM property_managers m JOIN users u ON u.id = m.user_id WHERE m.property_id = ? ORDER BY m.manager_role, u.name`).all(propertyId)
    .map((row) => ({ id: row.id, propertyId: row.property_id, userId: row.user_id, role: row.manager_role, name: row.name, email: row.email, accountRole: row.role, createdAt: row.created_at })) };
}

function communitySummary({ db, actor, url }) {
  requireFacilityStaff(actor);
  const propertyId = assertId(url.searchParams.get("propertyId"), "Property");
  const property = db.prepare("SELECT id, organization_id FROM properties WHERE id = ?").get(propertyId);
  if (!property) throw new HttpError(404, "Property not found.");
  assertOrgScope(actor, url, property.organization_id);
  const residents = db.prepare(`SELECT COUNT(*) AS n FROM property_residents r JOIN property_units u ON u.id = r.unit_id
    JOIN property_floors f ON f.id = u.floor_id JOIN property_buildings b ON b.id = f.building_id
    WHERE b.property_id = ? AND r.status = 'active'`).get(propertyId).n;
  const openRequests = db.prepare(`SELECT COUNT(*) AS n FROM tickets t JOIN property_units u ON u.id = t.property_unit_id
    JOIN property_floors f ON f.id = u.floor_id JOIN property_buildings b ON b.id = f.building_id
    WHERE b.property_id = ? AND t.service_type IS NOT NULL AND t.status NOT IN ('resolved','closed')`).get(propertyId).n;
  const activeWorkOrders = db.prepare(`SELECT COUNT(*) AS n FROM maintenance_schedules s JOIN property_rooms r ON r.id = s.property_room_id
    JOIN property_units u ON u.id = r.unit_id JOIN property_floors f ON f.id = u.floor_id JOIN property_buildings b ON b.id = f.building_id
    WHERE b.property_id = ? AND s.work_order = 1 AND s.active = 1`).get(propertyId).n;
  const overdueWorkOrders = db.prepare(`SELECT COUNT(*) AS n FROM maintenance_schedules s JOIN property_rooms r ON r.id = s.property_room_id
    JOIN property_units u ON u.id = r.unit_id JOIN property_floors f ON f.id = u.floor_id JOIN property_buildings b ON b.id = f.building_id
    WHERE b.property_id = ? AND s.work_order = 1 AND s.active = 1 AND s.next_due < ?`).get(propertyId, nowIso().slice(0, 10)).n;
  return { asOf: nowIso(), residents, openRequests, activeWorkOrders, overdueWorkOrders };
}

function assignManager({ db, actor, body }) {
  requireFacilityStaff(actor);
  const propertyId = assertId(body.propertyId, "Property");
  const property = db.prepare("SELECT id, organization_id FROM properties WHERE id = ?").get(propertyId);
  if (!property) throw new HttpError(404, "Property not found.");
  const userId = assertId(body.userId, "Manager");
  const user = db.prepare("SELECT id, role, organization_id FROM users WHERE id = ? AND active = 1").get(userId);
  if (!user || !(["admin", "technician"].includes(user.role) || user.organization_id === property.organization_id)) {
    throw new HttpError(400, "Choose an active OSVIA staff member or a user from this property’s organization.");
  }
  const role = assertEnum(body.role ?? "community_manager", ["community_manager", "site_manager", "maintenance_contact"], "manager assignment");
  const info = db.prepare("INSERT INTO property_managers (organization_id, property_id, user_id, manager_role, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(property.organization_id, propertyId, userId, role, nowIso());
  audit(db, actor.id, "property.manager.assign", "property_manager", info.lastInsertRowid, property.organization_id, { propertyId, userId, role }, actor.ip);
  return reply(201, { id: Number(info.lastInsertRowid), propertyId, userId, role });
}

function removeManager({ db, actor, params }) {
  requireFacilityStaff(actor);
  const row = db.prepare("SELECT * FROM property_managers WHERE id = ?").get(params.id);
  if (!row) throw new HttpError(404, "Assignment not found.");
  assertOrgScope(actor, { searchParams: new URLSearchParams() }, row.organization_id);
  db.prepare("DELETE FROM property_managers WHERE id = ?").run(row.id);
  audit(db, actor.id, "property.manager.remove", "property_manager", row.id, row.organization_id, { propertyId: row.property_id }, actor.ip);
  return { ok: true };
}

function myResidence({ db, actor }) {
  if (actor.role === "admin" || actor.role === "technician") throw new HttpError(403, "Resident access only.");
  const items = db.prepare(`SELECT r.id AS resident_id, r.name, r.email, r.phone, r.resident_type, r.status, r.unit_id,
    u.unit_number, p.id AS property_id, p.name AS property_name, b.name AS building_name, f.name AS floor_name
    FROM property_residents r JOIN property_units u ON u.id = r.unit_id JOIN property_floors f ON f.id = u.floor_id
    JOIN property_buildings b ON b.id = f.building_id JOIN properties p ON p.id = b.property_id
    WHERE r.organization_id = ? AND lower(r.email) = lower(?) AND r.status = 'active' AND p.active = 1 AND u.active = 1
    ORDER BY r.id`).all(actor.organizationId, actor.email).map((row) => ({
      residentId: row.resident_id, name: row.name, unitId: row.unit_id, unitNumber: row.unit_number,
      propertyId: row.property_id, propertyName: row.property_name, location: `${row.property_name} / ${row.building_name} / ${row.floor_name} / Unit ${row.unit_number}`,
      rooms: db.prepare("SELECT id, name, room_type AS roomType FROM property_rooms WHERE unit_id = ? AND active = 1 ORDER BY name").all(row.unit_id),
    }));
  return { items };
}
export const routes = [
  ["GET", "/api/properties/residents", listResidents],
  ["GET", "/api/properties/managers", listManagers],
  ["GET", "/api/properties/community-summary", communitySummary],
  ["GET", "/api/properties/my-residence", myResidence],
  ["POST", "/api/properties/residents", createResident],
  ["POST", "/api/properties/managers", assignManager],
  ["PATCH", "/api/properties/residents/:id", updateResident],
  ["DELETE", "/api/properties/managers/:id", removeManager],
];
