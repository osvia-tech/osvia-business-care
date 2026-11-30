import { requireStaff, scopeOrgId } from "../../auth.js";
import { audit } from "../../db.js";
import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import { assertBool, assertEmail, assertEnum, assertId, assertText, likePattern, nowIso, nullableText, optionalDate, optionalInt, pageParams } from "../../validate.js";
import { mustOrg } from "../organizations.js";
import { randomId } from "../../security.js";
import {
  ASSET_CATEGORIES, CONDITIONS, OPERATIONAL, PROPERTY_TYPES, assertOrgScope,
  orgFilter as organizationFilter, parentOrg, requirePropertyStaff as requireFacilityStaff, sameOrgId,
} from "./common.js";

function percentValue(value, label, max) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > max) throw new HttpError(400, `${label} must be greater than 0 and at most ${max}.`);
  return Math.round(number * 100) / 100;
}

function optionalNumber(value, label, min, max) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw new HttpError(400, `${label} must be from ${min} to ${max}.`);
  return Math.round(number * 100) / 100;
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
    systemName: row.system_name || "",
    qrCode: row.qr_code || "",
    parentAssetId: row.parent_asset_id,
    lastServiceDate: row.last_service_date,
    nextServiceDate: row.next_service_date,
    replacementCostUgx: row.replacement_cost_ugx,
    depreciationPercent: row.depreciation_percent || 0,
    supplier: row.supplier || "",
    lifecycleState: row.lifecycle_state || "operational",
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
  const filter = organizationFilter(actor, url, "p.organization_id");
  const properties = db.prepare(`SELECT p.*, o.name AS organization_name FROM properties p JOIN organizations o ON o.id = p.organization_id WHERE ${filter.sql} ORDER BY o.name, p.name`).all(...filter.args);
  const buildings = db.prepare(`SELECT id, property_id, name, notes, active FROM property_buildings b WHERE ${filter.sql.replaceAll("p.organization_id", "b.organization_id")}`).all(...filter.args);
  const floors = db.prepare(`SELECT id, building_id, name, floor_number, notes, active FROM property_floors f WHERE ${filter.sql.replaceAll("p.organization_id", "f.organization_id")}`).all(...filter.args);
  const units = db.prepare(`SELECT id, floor_id, unit_number, unit_type, notes, active, unit_factor, floor_area_sqm, usage_type, status, account_no FROM property_units u WHERE ${filter.sql.replaceAll("p.organization_id", "u.organization_id")}`).all(...filter.args);
  const rooms = db.prepare(`SELECT id, unit_id, name, room_type, notes, active FROM property_rooms r WHERE ${filter.sql.replaceAll("p.organization_id", "r.organization_id")}`).all(...filter.args);
  const assets = db.prepare(`${ASSET_SELECT} WHERE ${filter.sql.replaceAll("p.organization_id", "a.organization_id")}`).all(...filter.args).map(mapAsset);
  const byBuilding = new Map(buildings.map((x) => [x.id, { ...x, active: x.active === 1, floors: [] }]));
  const byFloor = new Map(floors.map((x) => [x.id, { ...x, floorNumber: x.floor_number, active: x.active === 1, units: [] }]));
  const byUnit = new Map(units.map((x) => [x.id, {
    ...x, unitNumber: x.unit_number, unitType: x.unit_type, unitFactor: x.unit_factor,
    floorAreaSqm: x.floor_area_sqm, usageType: x.usage_type, status: x.status,
    accountNo: x.account_no || "", active: x.active === 1, rooms: [],
  }]));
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
    propertyCode: row.property_code || "",
    registrationNo: row.registration_no || "",
    country: row.country || "Uganda",
    levyBasis: row.levy_basis || "equal",
    gateCount: row.gate_count || 0,
    gateLogRetentionMonths: row.gate_log_retention_months || 24,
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
  const propertyCode = nullableText(body.propertyCode, 80, "Property code");
  if (propertyCode && db.prepare("SELECT 1 FROM properties WHERE organization_id = ? AND property_code = ?").get(organizationId, propertyCode)) {
    throw new HttpError(400, "That property code is already used in this organization.");
  }
  const info = db.prepare(`INSERT INTO properties (
    organization_id, name, property_type, address, notes, property_code, registration_no, country,
    levy_basis, gate_count, gate_log_retention_months, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    organizationId,
    assertText(body.name, "Property name", 160),
    assertEnum(body.propertyType ?? "commercial", PROPERTY_TYPES, "property type"),
    nullableText(body.address, 300, "Address"),
    nullableText(body.notes, 2000, "Notes"),
    propertyCode,
    nullableText(body.registrationNo, 120, "Registration number"),
    nullableText(body.country, 80, "Country") || "Uganda",
    assertEnum(body.levyBasis ?? "equal", ["equal", "unit_factor", "floor_area"], "levy basis"),
    optionalInt(body.gateCount, "Gate count", 0, 50) || 0,
    optionalInt(body.gateLogRetentionMonths, "Gate log retention", 1, 120) || 24,
    now, now,
  );
  const id = Number(info.lastInsertRowid);
  audit(db, actor.id, "property.create", "property", id, organizationId, { name: body.name, propertyCode }, actor.ip);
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
  const result = db.prepare(`INSERT INTO property_units (
    organization_id, floor_id, unit_number, unit_type, notes, unit_factor, floor_area_sqm,
    usage_type, status, account_no, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      organizationId, floorId, assertText(body.unitNumber, "Unit or apartment", 80),
      assertText(body.unitType || "unit", "Unit type", 60), nullableText(body.notes, 2000, "Notes"),
      percentValue(body.unitFactor, "Unit factor", 1000) || 1,
      optionalNumber(body.floorAreaSqm, "Floor area", 0, 1_000_000),
      assertEnum(body.usageType ?? "unknown", ["owner_occupied", "tenant", "vacant", "common", "commercial", "unknown"], "usage type"),
      assertEnum(body.status ?? "vacant", ["occupied", "vacant", "maintenance", "retired"], "unit status"),
      nullableText(body.accountNo, 80, "Account number"), nowIso(), nowIso(),
    );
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
  const qrCode = nullableText(body.qrCode, 80, "QR code") || `FAC-${Date.now().toString(36).toUpperCase()}-${randomId(3).toUpperCase()}`;
  if (db.prepare("SELECT 1 FROM facility_assets WHERE organization_id = ? AND qr_code = ?").get(organizationId, qrCode)) {
    throw new HttpError(400, "That QR code is already used in this organization.");
  }
  const result = db.prepare(`INSERT INTO facility_assets (
    organization_id, room_id, parent_asset_id, device_id, name, category, asset_tag, qr_code, manufacturer, model, serial_number,
    system_name, condition, operational_status, lifecycle_state, install_date, last_service_date, next_service_date,
    warranty_expiry, replacement_cost_ugx, depreciation_percent, supplier, notes, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      organizationId, roomId,
      body.parentAssetId ? sameOrgId(db, "facility_assets", body.parentAssetId, organizationId, "Parent asset") : null,
      deviceForOrg(db, organizationId, body.deviceId), assertText(body.name, "Asset name", 160),
      assertEnum(body.category, ASSET_CATEGORIES, "facility asset category"), nullableText(body.assetTag, 80, "Asset tag"),
      qrCode,
      nullableText(body.manufacturer, 120, "Manufacturer"), nullableText(body.model, 120, "Model"), nullableText(body.serialNumber, 120, "Serial number"),
      nullableText(body.systemName, 120, "System name"),
      assertEnum(body.condition ?? "unknown", CONDITIONS, "condition"), assertEnum(body.operationalStatus ?? "in_service", OPERATIONAL, "operational status"),
      assertEnum(body.lifecycleState ?? "operational", ["operational", "standby", "disposed"], "lifecycle state"),
      optionalDate(body.installDate, "Install date"), optionalDate(body.lastServiceDate, "Last service date"), optionalDate(body.nextServiceDate, "Next service date"),
      optionalDate(body.warrantyExpiry, "Warranty expiry"), optionalInt(body.replacementCostUgx, "Replacement cost", 0, 1_000_000_000),
      percentValue(body.depreciationPercent, "Depreciation", 100) || 0, nullableText(body.supplier, 160, "Supplier"),
      nullableText(body.notes, 2000, "Notes"), nowIso(), nowIso(),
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

function patchEntity(kind, { db, actor, params, body, url }) {
  requireFacilityStaff(actor);
  const spec = EDITABLE[kind];
  const row = db.prepare(`SELECT * FROM ${spec.table} WHERE id = ?`).get(params.id);
  if (!row) throw new HttpError(404, "Not found.");
  assertOrgScope(actor, url, row.organization_id);
  const fields = {
    property: [
      ["name", "name", (v) => assertText(v, "Property name", 160)],
      ["propertyType", "property_type", (v) => assertEnum(v, PROPERTY_TYPES, "property type")],
      ["address", "address", (v) => nullableText(v, 300, "Address")],
      ["notes", "notes", (v) => nullableText(v, 2000, "Notes")],
      ["propertyCode", "property_code", (v) => nullableText(v, 80, "Property code")],
      ["registrationNo", "registration_no", (v) => nullableText(v, 120, "Registration number")],
      ["country", "country", (v) => nullableText(v, 80, "Country") || "Uganda"],
      ["levyBasis", "levy_basis", (v) => assertEnum(v, ["equal", "unit_factor", "floor_area"], "levy basis")],
      ["gateCount", "gate_count", (v) => optionalInt(v, "Gate count", 0, 50) || 0],
      ["gateLogRetentionMonths", "gate_log_retention_months", (v) => optionalInt(v, "Gate log retention", 1, 120) || 24],
      ["active", "active", assertBool],
    ],
    building: [["name", "name", (v) => assertText(v, "Building name", 160)], ["notes", "notes", (v) => nullableText(v, 2000, "Notes")], ["active", "active", assertBool]],
    floor: [["name", "name", (v) => assertText(v, "Floor name", 100)], ["floorNumber", "floor_number", (v) => optionalInt(v, "Floor number", -20, 300)], ["notes", "notes", (v) => nullableText(v, 2000, "Notes")], ["active", "active", assertBool]],
    unit: [
      ["unitNumber", "unit_number", (v) => assertText(v, "Unit or apartment", 80)],
      ["unitType", "unit_type", (v) => assertText(v, "Unit type", 60)],
      ["notes", "notes", (v) => nullableText(v, 2000, "Notes")],
      ["unitFactor", "unit_factor", (v) => percentValue(v, "Unit factor", 1000) || 1],
      ["floorAreaSqm", "floor_area_sqm", (v) => optionalNumber(v, "Floor area", 0, 1_000_000)],
      ["usageType", "usage_type", (v) => assertEnum(v, ["owner_occupied", "tenant", "vacant", "common", "commercial", "unknown"], "usage type")],
      ["status", "status", (v) => assertEnum(v, ["occupied", "vacant", "maintenance", "retired"], "unit status")],
      ["accountNo", "account_no", (v) => nullableText(v, 80, "Account number")],
      ["active", "active", assertBool],
    ],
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
  db.prepare(`UPDATE ${spec.table} SET ${assignments.join(", ")} WHERE id = ? AND organization_id = ?`).run(...values, row.organization_id);
  audit(db, actor.id, spec.event, kind, row.id, row.organization_id, { changed: Object.keys(changed) }, actor.ip);
  return { ok: true };
}

function patchAsset({ db, actor, params, body, url }) {
  requireFacilityStaff(actor);
  const row = db.prepare("SELECT * FROM facility_assets WHERE id = ?").get(params.id);
  if (!row) throw new HttpError(404, "Not found.");
  assertOrgScope(actor, url, row.organization_id);
  const fields = [
    ["name", "name", (v) => assertText(v, "Asset name", 160)],
    ["category", "category", (v) => assertEnum(v, ASSET_CATEGORIES, "facility asset category")],
    ["assetTag", "asset_tag", (v) => nullableText(v, 80, "Asset tag")],
    ["manufacturer", "manufacturer", (v) => nullableText(v, 120, "Manufacturer")],
    ["model", "model", (v) => nullableText(v, 120, "Model")],
    ["serialNumber", "serial_number", (v) => nullableText(v, 120, "Serial number")],
    ["systemName", "system_name", (v) => nullableText(v, 120, "System name")],
    ["qrCode", "qr_code", (v) => nullableText(v, 80, "QR code")],
    ["parentAssetId", "parent_asset_id", (v) => v ? sameOrgId(db, "facility_assets", v, row.organization_id, "Parent asset") : null],
    ["condition", "condition", (v) => assertEnum(v, CONDITIONS, "condition")],
    ["operationalStatus", "operational_status", (v) => assertEnum(v, OPERATIONAL, "operational status")],
    ["lifecycleState", "lifecycle_state", (v) => assertEnum(v, ["operational", "standby", "disposed"], "lifecycle state")],
    ["installDate", "install_date", (v) => optionalDate(v, "Install date")],
    ["lastServiceDate", "last_service_date", (v) => optionalDate(v, "Last service date")],
    ["nextServiceDate", "next_service_date", (v) => optionalDate(v, "Next service date")],
    ["warrantyExpiry", "warranty_expiry", (v) => optionalDate(v, "Warranty expiry")],
    ["replacementCostUgx", "replacement_cost_ugx", (v) => optionalInt(v, "Replacement cost", 0, 1_000_000_000)],
    ["depreciationPercent", "depreciation_percent", (v) => percentValue(v, "Depreciation", 100) || 0],
    ["supplier", "supplier", (v) => nullableText(v, 160, "Supplier")],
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
  db.prepare(`UPDATE facility_assets SET ${assignments.join(", ")} WHERE id = ? AND organization_id = ?`).run(...values, row.organization_id);
  audit(db, actor.id, "facility_asset.update", "facility_asset", row.id, row.organization_id, { changed }, actor.ip);
  return { ok: true };
}

export const routes = [
  ["GET", "/api/properties", treeProperties],
  ["GET", "/api/properties/assets", listAssets],
  ["POST", "/api/properties", (ctx) => reply(201, createProperty(ctx))],
  ["POST", "/api/properties/buildings", (ctx) => reply(201, createBuilding(ctx))],
  ["POST", "/api/properties/floors", (ctx) => reply(201, createFloor(ctx))],
  ["POST", "/api/properties/units", (ctx) => reply(201, createUnit(ctx))],
  ["POST", "/api/properties/rooms", (ctx) => reply(201, createRoom(ctx))],
  ["POST", "/api/properties/assets", (ctx) => reply(201, createAsset(ctx))],
  ["PATCH", "/api/properties/:id", (ctx) => patchEntity("property", ctx)],
  ["PATCH", "/api/properties/buildings/:id", (ctx) => patchEntity("building", ctx)],
  ["PATCH", "/api/properties/floors/:id", (ctx) => patchEntity("floor", ctx)],
  ["PATCH", "/api/properties/units/:id", (ctx) => patchEntity("unit", ctx)],
  ["PATCH", "/api/properties/rooms/:id", (ctx) => patchEntity("room", ctx)],
  ["PATCH", "/api/properties/assets/:id", patchAsset],
];
