import { requireStaff, scopeOrgId } from "../auth.js";
import { audit } from "../db.js";
import { HttpError } from "../errors.js";
import { reply } from "../http.js";
import { assertBool, assertEmail, assertEnum, assertId, assertText, likePattern, nowIso, nullableText, optionalDate, optionalInt, pageParams } from "../validate.js";
import { mustOrg } from "./organizations.js";

const PROPERTY_TYPES = ["residential", "commercial", "industrial", "mixed_use", "other"];
const ASSET_CATEGORIES = ["hvac", "electrical", "plumbing", "fire_safety", "security", "elevator", "water", "backup_power", "network", "other"];
const CONDITIONS = ["good", "fair", "poor", "unknown"];
const OPERATIONAL = ["in_service", "maintenance", "out_of_service", "retired"];

function requireFacilityStaff(actor) {
  requireStaff(actor);
}

function organizationFilter(actor, url, column = "p.organization_id") {
  const requested = url.searchParams.get("organizationId");
  if (requested) return { sql: `${column} = ?`, args: [scopeOrgId(actor, requested)] };
  return { sql: "1 = 1", args: [] };
}

function parentOrg(db, table, id, label) {
  const row = db.prepare(`SELECT organization_id FROM ${table} WHERE id = ? AND active = 1`).get(id);
  if (!row) throw new HttpError(404, `${label} not found.`);
  return row.organization_id;
}

function deviceForOrg(db, organizationId, value) {
  if (value === undefined || value === null || value === "") return null;
  const id = assertId(value, "Linked device");
  if (!db.prepare("SELECT 1 FROM devices WHERE id = ? AND organization_id = ? AND archived_at IS NULL").get(id, organizationId)) {
    throw new HttpError(400, "Choose an active device from the same organization.");
  }
  return id;
}

const ASSET_SELECT = `
  SELECT a.*, o.name AS organization_name, r.name AS room_name, u.unit_number, f.name AS floor_name,
         b.name AS building_name, p.name AS property_name, d.name AS device_name
  FROM facility_assets a
  JOIN organizations o ON o.id = a.organization_id
  JOIN property_rooms r ON r.id = a.room_id
  JOIN property_units u ON u.id = r.unit_id
  JOIN property_floors f ON f.id = u.floor_id
  JOIN property_buildings b ON b.id = f.building_id
  JOIN properties p ON p.id = b.property_id
  LEFT JOIN devices d ON d.id = a.device_id
`;

function mapAsset(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    roomId: row.room_id,
    deviceId: row.device_id,
    deviceName: row.device_name || "",
    name: row.name,
    category: row.category,
    assetTag: row.asset_tag || "",
    manufacturer: row.manufacturer || "",
    model: row.model || "",
    serialNumber: row.serial_number || "",
    condition: row.condition,
    operationalStatus: row.operational_status,
    installDate: row.install_date,
    warrantyExpiry: row.warranty_expiry,
    notes: row.notes || "",
    active: row.active === 1,
    location: [row.property_name, row.building_name, row.floor_name, `Unit ${row.unit_number}`, row.room_name].join(" / "),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function treeProperties({ db, actor, url }) {
  requireFacilityStaff(actor);
  const filter = organizationFilter(actor, url);
  const properties = db.prepare(`SELECT p.*, o.name AS organization_name FROM properties p JOIN organizations o ON o.id = p.organization_id WHERE ${filter.sql} ORDER BY o.name, p.name`).all(...filter.args);
  const buildings = db.prepare(`SELECT id, property_id, name, notes, active FROM property_buildings b WHERE ${filter.sql.replaceAll("p.organization_id", "b.organization_id")}`).all(...filter.args);
  const floors = db.prepare(`SELECT id, building_id, name, floor_number, notes, active FROM property_floors f WHERE ${filter.sql.replaceAll("p.organization_id", "f.organization_id")}`).all(...filter.args);
  const units = db.prepare(`SELECT id, floor_id, unit_number, unit_type, notes, active FROM property_units u WHERE ${filter.sql.replaceAll("p.organization_id", "u.organization_id")}`).all(...filter.args);
  const rooms = db.prepare(`SELECT id, unit_id, name, room_type, notes, active FROM property_rooms r WHERE ${filter.sql.replaceAll("p.organization_id", "r.organization_id")}`).all(...filter.args);
  const assets = db.prepare(`${ASSET_SELECT} WHERE ${filter.sql.replaceAll("p.organization_id", "a.organization_id")}`).all(...filter.args).map(mapAsset);
  const byBuilding = new Map(buildings.map((x) => [x.id, { ...x, active: x.active === 1, floors: [] }]));
  const byFloor = new Map(floors.map((x) => [x.id, { ...x, floorNumber: x.floor_number, active: x.active === 1, units: [] }]));
  const byUnit = new Map(units.map((x) => [x.id, { ...x, unitNumber: x.unit_number, unitType: x.unit_type, active: x.active === 1, rooms: [] }]));
  const byRoom = new Map(rooms.map((x) => [x.id, { ...x, roomType: x.room_type, active: x.active === 1, assets: [] }]));
  for (const asset of assets) byRoom.get(asset.roomId)?.assets.push(asset);
  for (const room of rooms) byUnit.get(room.unit_id)?.rooms.push(byRoom.get(room.id));
  for (const unit of units) byFloor.get(unit.floor_id)?.units.push(byUnit.get(unit.id));
  for (const floor of floors) byBuilding.get(floor.building_id)?.floors.push(byFloor.get(floor.id));
  const items = properties.map((row) => ({
    id: row.id,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    name: row.name,
    propertyType: row.property_type,
    address: row.address || "",
    notes: row.notes || "",
    active: row.active === 1,
    buildings: [],
  }));
  const propertyMap = new Map(items.map((x) => [x.id, x]));
  for (const building of buildings) propertyMap.get(building.property_id)?.buildings.push(byBuilding.get(building.id));
  return { items, total: items.length };
}

function listAssets({ db, actor, url }) {
  requireFacilityStaff(actor);
  const { page, limit, offset, q, orderBy } = pageParams(url, {
    name: "a.name", category: "a.category", condition: "a.condition", status: "a.operational_status", warranty: "a.warranty_expiry",
    location: "p.name", organization: "o.name",
  }, "name");
  const filter = organizationFilter(actor, url, "a.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const active = url.searchParams.get("active");
  if (active === "active") where.push("a.active = 1");
  else if (active === "archived" || (active === null && url.searchParams.get("archived") === "1")) where.push("a.active = 0");
  else if (active === null) where.push("a.active = 1");
  else if (active !== "all") throw new HttpError(400, "Choose a valid active-asset filter.");
  const category = url.searchParams.get("category");
  if (category) where.push("a.category = ?"), args.push(assertEnum(category, ASSET_CATEGORIES, "facility asset category"));
  const condition = url.searchParams.get("condition");
  if (condition) where.push("a.condition = ?"), args.push(assertEnum(condition, CONDITIONS, "condition"));
  const status = url.searchParams.get("status");
  if (status) where.push("a.operational_status = ?"), args.push(assertEnum(status, OPERATIONAL, "operational status"));
  if (q) {
    const pattern = likePattern(q);
    where.push("(a.name LIKE ? ESCAPE '\\' OR a.asset_tag LIKE ? ESCAPE '\\' OR a.manufacturer LIKE ? ESCAPE '\\' OR a.model LIKE ? ESCAPE '\\' OR a.serial_number LIKE ? ESCAPE '\\' OR r.name LIKE ? ESCAPE '\\' OR u.unit_number LIKE ? ESCAPE '\\' OR f.name LIKE ? ESCAPE '\\' OR b.name LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')");
    args.push(...Array(10).fill(pattern));
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = db.prepare(`SELECT COUNT(*) AS n FROM facility_assets a JOIN property_rooms r ON r.id = a.room_id JOIN property_units u ON u.id = r.unit_id JOIN property_floors f ON f.id = u.floor_id JOIN property_buildings b ON b.id = f.building_id JOIN properties p ON p.id = b.property_id ${clause}`).get(...args).n;
  const rows = db.prepare(`${ASSET_SELECT} ${clause} ORDER BY ${orderBy || "o.name ASC, a.name ASC"}, a.id LIMIT ? OFFSET ?`).all(...args, limit, offset);
  return { items: rows.map(mapAsset), page, pageSize: limit, total };
}

function createProperty({ db, actor, body, req }) {
  requireFacilityStaff(actor);
  const organizationId = scopeOrgId(actor, body.organizationId);
  mustOrg(db, organizationId);
  const now = nowIso();
  const info = db.prepare(`INSERT INTO properties (organization_id, name, property_type, address, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    organizationId,
    assertText(body.name, "Property name", 160),
    assertEnum(body.propertyType ?? "commercial", PROPERTY_TYPES, "property type"),
    nullableText(body.address, 300, "Address"),
    nullableText(body.notes, 2000, "Notes"), now, now,
  );
  const id = Number(info.lastInsertRowid);
  audit(db, actor.id, "property.create", "property", id, organizationId, { name: body.name }, actor.ip);
  return { id, organizationId };
}

function createBuilding({ db, actor, body }) {
  requireFacilityStaff(actor);
  const propertyId = assertId(body.propertyId, "Property");
  const organizationId = parentOrg(db, "properties", propertyId, "Property");
  const now = nowIso();
  const result = db.prepare("INSERT INTO property_buildings (organization_id, property_id, name, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(organizationId, propertyId, assertText(body.name, "Building name", 160), nullableText(body.notes, 2000, "Notes"), now, now);
  const id = Number(result.lastInsertRowid);
  audit(db, actor.id, "property.building.create", "property_building", id, organizationId, { propertyId }, actor.ip);
  return { id, organizationId };
}

function createFloor({ db, actor, body }) {
  requireFacilityStaff(actor);
  const buildingId = assertId(body.buildingId, "Building");
  const organizationId = parentOrg(db, "property_buildings", buildingId, "Building");
  const result = db.prepare("INSERT INTO property_floors (organization_id, building_id, name, floor_number, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(organizationId, buildingId, assertText(body.name, "Floor name", 100), optionalInt(body.floorNumber, "Floor number", -20, 300), nullableText(body.notes, 2000, "Notes"), nowIso(), nowIso());
  const id = Number(result.lastInsertRowid);
  audit(db, actor.id, "property.floor.create", "property_floor", id, organizationId, { buildingId }, actor.ip);
  return { id, organizationId };
}

function createUnit({ db, actor, body }) {
  requireFacilityStaff(actor);
  const floorId = assertId(body.floorId, "Floor");
  const organizationId = parentOrg(db, "property_floors", floorId, "Floor");
  const result = db.prepare("INSERT INTO property_units (organization_id, floor_id, unit_number, unit_type, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(organizationId, floorId, assertText(body.unitNumber, "Unit or apartment", 80), assertText(body.unitType || "unit", "Unit type", 60), nullableText(body.notes, 2000, "Notes"), nowIso(), nowIso());
  const id = Number(result.lastInsertRowid);
  audit(db, actor.id, "property.unit.create", "property_unit", id, organizationId, { floorId }, actor.ip);
  return { id, organizationId };
}

function createRoom({ db, actor, body }) {
  requireFacilityStaff(actor);
  const unitId = assertId(body.unitId, "Unit");
  const organizationId = parentOrg(db, "property_units", unitId, "Unit");
  const result = db.prepare("INSERT INTO property_rooms (organization_id, unit_id, name, room_type, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(organizationId, unitId, assertText(body.name, "Room name", 100), assertText(body.roomType || "other", "Room type", 60), nullableText(body.notes, 2000, "Notes"), nowIso(), nowIso());
  const id = Number(result.lastInsertRowid);
  audit(db, actor.id, "property.room.create", "property_room", id, organizationId, { unitId }, actor.ip);
  return { id, organizationId };
}

function createAsset({ db, actor, body }) {
  requireFacilityStaff(actor);
  const roomId = assertId(body.roomId, "Room");
  const organizationId = parentOrg(db, "property_rooms", roomId, "Room");
  const result = db.prepare(`INSERT INTO facility_assets (
    organization_id, room_id, device_id, name, category, asset_tag, manufacturer, model, serial_number,
    condition, operational_status, install_date, warranty_expiry, notes, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      organizationId, roomId, deviceForOrg(db, organizationId, body.deviceId), assertText(body.name, "Asset name", 160),
      assertEnum(body.category, ASSET_CATEGORIES, "facility asset category"), nullableText(body.assetTag, 80, "Asset tag"),
      nullableText(body.manufacturer, 120, "Manufacturer"), nullableText(body.model, 120, "Model"), nullableText(body.serialNumber, 120, "Serial number"),
      assertEnum(body.condition ?? "unknown", CONDITIONS, "condition"), assertEnum(body.operationalStatus ?? "in_service", OPERATIONAL, "operational status"),
      optionalDate(body.installDate, "Install date"), optionalDate(body.warrantyExpiry, "Warranty expiry"), nullableText(body.notes, 2000, "Notes"), nowIso(), nowIso(),
    );
  const id = Number(result.lastInsertRowid);
  audit(db, actor.id, "facility_asset.create", "facility_asset", id, organizationId, { roomId, deviceId: body.deviceId || null }, actor.ip);
  return { id, organizationId };
}

const EDITABLE = {
  property: { table: "properties", event: "property.update" },
  building: { table: "property_buildings", event: "property.building.update" },
  floor: { table: "property_floors", event: "property.floor.update" },
  unit: { table: "property_units", event: "property.unit.update" },
  room: { table: "property_rooms", event: "property.room.update" },
};

function patchEntity(kind, { db, actor, params, body }) {
  requireFacilityStaff(actor);
  const spec = EDITABLE[kind];
  const row = db.prepare(`SELECT * FROM ${spec.table} WHERE id = ?`).get(params.id);
  if (!row) throw new HttpError(404, "Not found.");
  const fields = {
    property: [
      ["name", "name", (v) => assertText(v, "Property name", 160)],
      ["propertyType", "property_type", (v) => assertEnum(v, PROPERTY_TYPES, "property type")],
      ["address", "address", (v) => nullableText(v, 300, "Address")],
      ["notes", "notes", (v) => nullableText(v, 2000, "Notes")],
      ["active", "active", assertBool],
    ],
    building: [["name", "name", (v) => assertText(v, "Building name", 160)], ["notes", "notes", (v) => nullableText(v, 2000, "Notes")], ["active", "active", assertBool]],
    floor: [["name", "name", (v) => assertText(v, "Floor name", 100)], ["floorNumber", "floor_number", (v) => optionalInt(v, "Floor number", -20, 300)], ["notes", "notes", (v) => nullableText(v, 2000, "Notes")], ["active", "active", assertBool]],
    unit: [["unitNumber", "unit_number", (v) => assertText(v, "Unit or apartment", 80)], ["unitType", "unit_type", (v) => assertText(v, "Unit type", 60)], ["notes", "notes", (v) => nullableText(v, 2000, "Notes")], ["active", "active", assertBool]],
    room: [["name", "name", (v) => assertText(v, "Room name", 100)], ["roomType", "room_type", (v) => assertText(v, "Room type", 60)], ["notes", "notes", (v) => nullableText(v, 2000, "Notes")], ["active", "active", assertBool]],
  }[kind];
  const assignments = [];
  const values = [];
  const changed = {};
  for (const [key, column, convert] of fields) {
    if (body[key] === undefined) continue;
    const value = convert(body[key]);
    assignments.push(`${column} = ?`);
    values.push(value);
    if (String(row[column] ?? "") !== String(value ?? "")) changed[key] = true;
  }
  if (!assignments.length) throw new HttpError(400, "Provide at least one field to update.");
  assignments.push("updated_at = ?");
  values.push(nowIso(), row.id);
  db.prepare(`UPDATE ${spec.table} SET ${assignments.join(", ")} WHERE id = ?`).run(...values);
  audit(db, actor.id, spec.event, kind, row.id, row.organization_id, { changed: Object.keys(changed) }, actor.ip);
  return { ok: true };
}

function patchAsset({ db, actor, params, body }) {
  requireFacilityStaff(actor);
  const row = db.prepare("SELECT * FROM facility_assets WHERE id = ?").get(params.id);
  if (!row) throw new HttpError(404, "Not found.");
  const fields = [
    ["name", "name", (v) => assertText(v, "Asset name", 160)],
    ["category", "category", (v) => assertEnum(v, ASSET_CATEGORIES, "facility asset category")],
    ["assetTag", "asset_tag", (v) => nullableText(v, 80, "Asset tag")],
    ["manufacturer", "manufacturer", (v) => nullableText(v, 120, "Manufacturer")],
    ["model", "model", (v) => nullableText(v, 120, "Model")],
    ["serialNumber", "serial_number", (v) => nullableText(v, 120, "Serial number")],
    ["condition", "condition", (v) => assertEnum(v, CONDITIONS, "condition")],
    ["operationalStatus", "operational_status", (v) => assertEnum(v, OPERATIONAL, "operational status")],
    ["installDate", "install_date", (v) => optionalDate(v, "Install date")],
    ["warrantyExpiry", "warranty_expiry", (v) => optionalDate(v, "Warranty expiry")],
    ["notes", "notes", (v) => nullableText(v, 2000, "Notes")],
    ["active", "active", assertBool],
  ];
  const assignments = [];
  const values = [];
  const changed = [];
  for (const [key, column, convert] of fields) {
    if (body[key] === undefined) continue;
    const value = convert(body[key]);
    assignments.push(`${column} = ?`);
    values.push(value);
    if (String(row[column] ?? "") !== String(value ?? "")) changed.push(key);
  }
  if (body.deviceId !== undefined) {
    const value = deviceForOrg(db, row.organization_id, body.deviceId);
    assignments.push("device_id = ?");
    values.push(value);
    changed.push("deviceId");
  }
  if (body.roomId !== undefined) {
    const roomId = assertId(body.roomId, "Room");
    if (parentOrg(db, "property_rooms", roomId, "Room") !== row.organization_id) throw new HttpError(400, "The room belongs to another organization.");
    assignments.push("room_id = ?");
    values.push(roomId);
    changed.push("roomId");
  }
  if (!assignments.length) throw new HttpError(400, "Provide at least one field to update.");
  assignments.push("updated_at = ?");
  values.push(nowIso(), row.id);
  db.prepare(`UPDATE facility_assets SET ${assignments.join(", ")} WHERE id = ?`).run(...values);
  audit(db, actor.id, "facility_asset.update", "facility_asset", row.id, row.organization_id, { changed }, actor.ip);
  return { ok: true };
}

function listResidents({ db, actor, url }) {
  requireFacilityStaff(actor);
  const propertyId = assertId(url.searchParams.get("propertyId"), "Property");
  const property = db.prepare("SELECT id, organization_id FROM properties WHERE id = ?").get(propertyId);
  if (!property) throw new HttpError(404, "Property not found.");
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
  const residentType = assertEnum(body.residentType ?? "tenant", ["owner", "tenant", "household_member"], "resident type");
  const status = assertEnum(body.status ?? "active", ["active", "pending", "moved_out"], "resident status");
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
  const status = body.status === undefined ? row.status : assertEnum(body.status, ["active", "pending", "moved_out"], "resident status");
  const moveOutDate = body.moveOutDate === undefined ? row.move_out_date : optionalDate(body.moveOutDate, "Move-out date");
  db.prepare("UPDATE property_residents SET status = ?, move_out_date = ?, updated_at = ? WHERE id = ?")
    .run(status, moveOutDate, nowIso(), row.id);
  audit(db, actor.id, "property.resident.update", "property_resident", row.id, row.organization_id, { status }, actor.ip);
  return { ok: true };
}

function listManagers({ db, actor, url }) {
  requireFacilityStaff(actor);
  const propertyId = assertId(url.searchParams.get("propertyId"), "Property");
  if (!db.prepare("SELECT 1 FROM properties WHERE id = ?").get(propertyId)) throw new HttpError(404, "Property not found.");
  return { items: db.prepare(`SELECT m.id, m.property_id, m.user_id, m.manager_role, m.created_at, u.name, u.email, u.role
    FROM property_managers m JOIN users u ON u.id = m.user_id WHERE m.property_id = ? ORDER BY m.manager_role, u.name`).all(propertyId)
    .map((row) => ({ id: row.id, propertyId: row.property_id, userId: row.user_id, role: row.manager_role, name: row.name, email: row.email, accountRole: row.role, createdAt: row.created_at })) };
}

function communitySummary({ db, actor, url }) {
  requireFacilityStaff(actor);
  const propertyId = assertId(url.searchParams.get("propertyId"), "Property");
  if (!db.prepare("SELECT 1 FROM properties WHERE id = ?").get(propertyId)) throw new HttpError(404, "Property not found.");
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
  ["GET", "/api/properties", treeProperties],
  ["GET", "/api/properties/assets", listAssets],
  ["GET", "/api/properties/residents", listResidents],
  ["GET", "/api/properties/managers", listManagers],
  ["GET", "/api/properties/community-summary", communitySummary],
  ["GET", "/api/properties/my-residence", myResidence],
  ["POST", "/api/properties", (ctx) => reply(201, createProperty(ctx))],
  ["POST", "/api/properties/buildings", (ctx) => reply(201, createBuilding(ctx))],
  ["POST", "/api/properties/floors", (ctx) => reply(201, createFloor(ctx))],
  ["POST", "/api/properties/units", (ctx) => reply(201, createUnit(ctx))],
  ["POST", "/api/properties/rooms", (ctx) => reply(201, createRoom(ctx))],
  ["POST", "/api/properties/assets", (ctx) => reply(201, createAsset(ctx))],
  ["POST", "/api/properties/residents", createResident],
  ["POST", "/api/properties/managers", assignManager],
  ["PATCH", "/api/properties/:id", (ctx) => patchEntity("property", ctx)],
  ["PATCH", "/api/properties/buildings/:id", (ctx) => patchEntity("building", ctx)],
  ["PATCH", "/api/properties/floors/:id", (ctx) => patchEntity("floor", ctx)],
  ["PATCH", "/api/properties/units/:id", (ctx) => patchEntity("unit", ctx)],
  ["PATCH", "/api/properties/rooms/:id", (ctx) => patchEntity("room", ctx)],
  ["PATCH", "/api/properties/assets/:id", patchAsset],
  ["PATCH", "/api/properties/residents/:id", updateResident],
  ["DELETE", "/api/properties/managers/:id", removeManager],
];
