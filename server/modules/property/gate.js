import { randomId } from "../../security.js";
import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import { transaction } from "../../db.js";
import { notifyUsers, staffIds } from "../../notify.js";
import {
  assertDateTime, assertEnum, assertId, assertText, likePattern, nullableText,
  nowIso, pageParams,
} from "../../validate.js";
import {
  GATE_DIRECTIONS, GATE_STATUSES, VISITOR_STATUSES, assertOrgScope, auditWrite,
  orgFilter, parentOrg, requirePropertyStaff, residentForActor, sameOrgId,
} from "./common.js";

function passCode(db, organizationId) {
  const prefix = "VIS";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = `${prefix}-${Date.now().toString(36).toUpperCase()}-${randomId(3).toUpperCase()}`;
    if (!db.prepare("SELECT 1 FROM visitor_passes WHERE organization_id = ? AND pass_code = ?").get(organizationId, code)) return code;
  }
  throw new HttpError(500, "Could not generate a unique visitor pass code. Try again.");
}

const PASS_SELECT = `
  SELECT v.*, p.name AS property_name, r.name AS resident_name, u.unit_number
  FROM visitor_passes v JOIN properties p ON p.id = v.property_id
  LEFT JOIN property_residents r ON r.id = v.resident_id
  LEFT JOIN property_units u ON u.id = r.unit_id
`;

function mapPass(row) {
  return {
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name,
    residentId: row.resident_id, residentName: row.resident_name || "", unitNumber: row.unit_number || "",
    visitorName: row.visitor_name, visitorPhone: row.visitor_phone || "", vehiclePlate: row.vehicle_plate || "",
    purpose: row.purpose || "", validFrom: row.valid_from, validUntil: row.valid_until, expectedAt: row.expected_at,
    passCode: row.pass_code, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
    expired: row.valid_until < nowIso(),
  };
}

function listPasses(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { visitor: "v.visitor_name", from: "v.valid_from", until: "v.valid_until", status: "v.status", property: "p.name" }, "from");
  const filter = orgFilter(ctx.actor, ctx.url, "v.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const propertyId = ctx.url.searchParams.get("propertyId");
  if (propertyId) where.push("v.property_id = ?"), args.push(assertId(propertyId, "Property"));
  const status = ctx.url.searchParams.get("status");
  if (status) where.push("v.status = ?"), args.push(assertEnum(status, VISITOR_STATUSES, "visitor pass status"));
  const active = ctx.url.searchParams.get("active");
  if (active === "yes") where.push("v.valid_from <= ? AND v.valid_until >= ?"), args.push(nowIso(), nowIso());
  if (q) {
    const pattern = likePattern(q);
    where.push("(v.visitor_name LIKE ? ESCAPE '\\' OR v.vehicle_plate LIKE ? ESCAPE '\\' OR v.pass_code LIKE ? ESCAPE '\\' OR r.name LIKE ? ESCAPE '\\')");
    args.push(...Array(4).fill(pattern));
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM visitor_passes v LEFT JOIN property_residents r ON r.id = v.resident_id ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`${PASS_SELECT} ${clause} ORDER BY ${orderBy || "v.valid_from DESC"}, v.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map(mapPass);
  return { items, page, pageSize: limit, total };
}

function createPass(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.body.propertyId, "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const residentId = ctx.body.residentId ? sameOrgId(ctx.db, "property_residents", ctx.body.residentId, organizationId, "Resident") : null;
  const validFrom = assertDateTime(ctx.body.validFrom, "Valid from");
  const validUntil = assertDateTime(ctx.body.validUntil, "Valid until");
  if (validUntil < validFrom) throw new HttpError(400, "Valid until must be on or after valid from.");
  const now = nowIso();
  const code = passCode(ctx.db, organizationId);
  const watchlistHit = ctx.db.prepare(`SELECT 1 FROM watchlist WHERE organization_id = ? AND status = 'active'
    AND (lower(subject_name) = lower(?) OR (phone IS NOT NULL AND phone = ?))`).get(organizationId, String(ctx.body.visitorName).trim(), ctx.body.visitorPhone || null);
  const info = ctx.db.prepare(`INSERT INTO visitor_passes (organization_id, property_id, resident_id, visitor_name, visitor_phone,
    vehicle_plate, purpose, valid_from, valid_until, expected_at, pass_code, status, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    organizationId, propertyId, residentId, assertText(ctx.body.visitorName, "Visitor name", 120),
    nullableText(ctx.body.visitorPhone, 40, "Visitor phone"), nullableText(ctx.body.vehiclePlate, 40, "Vehicle plate"),
    nullableText(ctx.body.purpose, 300, "Purpose"), validFrom, validUntil,
    ctx.body.expectedAt ? assertDateTime(ctx.body.expectedAt, "Expected at") : null,
    code, watchlistHit ? "refused" : assertEnum(ctx.body.status ?? "planned", VISITOR_STATUSES, "visitor pass status"),
    ctx.actor.id, now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.visitor.create", "visitor_pass", id, organizationId, { passCode: code, propertyId, watchlistHit: Boolean(watchlistHit) });
  return reply(201, { id, organizationId, passCode: code, status: watchlistHit ? "refused" : (ctx.body.status ?? "planned") });
}

function updatePass(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM visitor_passes WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Visitor pass not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const status = assertEnum(ctx.body.status, VISITOR_STATUSES, "visitor pass status");
  ctx.db.prepare("UPDATE visitor_passes SET status = ?, updated_at = ? WHERE id = ? AND organization_id = ?").run(status, nowIso(), row.id, row.organization_id);
  auditWrite(ctx, "property.visitor.status", "visitor_pass", row.id, row.organization_id, { status });
  return { ok: true };
}

function listGateLogs(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { time: "g.event_time", visitor: "g.visitor_name", plate: "g.vehicle_plate", status: "g.status" }, "time");
  const filter = orgFilter(ctx.actor, ctx.url, "g.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const propertyId = ctx.url.searchParams.get("propertyId");
  if (propertyId) where.push("g.property_id = ?"), args.push(assertId(propertyId, "Property"));
  const direction = ctx.url.searchParams.get("direction");
  if (direction) where.push("g.direction = ?"), args.push(assertEnum(direction, GATE_DIRECTIONS, "direction"));
  if (q) {
    const pattern = likePattern(q);
    where.push("(g.visitor_name LIKE ? ESCAPE '\\' OR g.vehicle_plate LIKE ? ESCAPE '\\' OR g.gate_name LIKE ? ESCAPE '\\')");
    args.push(...Array(3).fill(pattern));
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM gate_logs g ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`SELECT g.*, p.name AS property_name FROM gate_logs g JOIN properties p ON p.id = g.property_id
    ${clause} ORDER BY ${orderBy || "g.event_time DESC"}, g.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => ({
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name,
    passId: row.pass_id, direction: row.direction, eventTime: row.event_time, gateName: row.gate_name || "",
    officerName: row.officer_name || "", visitorName: row.visitor_name, vehiclePlate: row.vehicle_plate || "",
    status: row.status, reason: row.reason || "", photoReference: row.photo_reference || "",
    watchlistHit: row.watchlist_hit === 1, createdAt: row.created_at,
  }));
  return { items, page, pageSize: limit, total };
}

function createGateLog(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.body.propertyId, "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  let pass = null;
  if (ctx.body.passId) pass = ctx.db.prepare("SELECT * FROM visitor_passes WHERE id = ? AND organization_id = ? AND property_id = ?").get(assertId(ctx.body.passId, "Visitor pass"), organizationId, propertyId);
  const visitorName = pass?.visitor_name || assertText(ctx.body.visitorName, "Visitor name", 120);
  const hit = ctx.db.prepare(`SELECT 1 FROM watchlist WHERE organization_id = ? AND status = 'active'
    AND (lower(subject_name) = lower(?) OR (? IS NOT NULL AND phone = ?))`).get(organizationId, visitorName, ctx.body.vehiclePlate || null, ctx.body.vehiclePlate || null);
  const status = hit ? "refused" : assertEnum(ctx.body.status ?? "allowed", GATE_STATUSES, "gate status");
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO gate_logs (organization_id, property_id, pass_id, direction, event_time, gate_name,
    officer_name, visitor_name, vehicle_plate, status, reason, photo_reference, watchlist_hit, recorded_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    organizationId, propertyId, pass?.id || null, assertEnum(ctx.body.direction, GATE_DIRECTIONS, "direction"),
    ctx.body.eventTime ? assertDateTime(ctx.body.eventTime, "Event time") : now,
    nullableText(ctx.body.gateName, 80, "Gate"), nullableText(ctx.body.officerName, 120, "Officer"),
    visitorName, nullableText(ctx.body.vehiclePlate, 40, "Vehicle plate"), status,
    nullableText(ctx.body.reason, 500, "Reason"), nullableText(ctx.body.photoReference, 300, "Photo reference"), hit ? 1 : 0,
    ctx.actor.id, now,
  );
  const id = Number(info.lastInsertRowid);
  if (pass) ctx.db.prepare("UPDATE visitor_passes SET status = ?, updated_at = ? WHERE id = ? AND organization_id = ?")
    .run(status === "allowed" && ctx.body.direction === "in" ? "active" : status === "refused" ? "refused" : pass.status, now, pass.id, organizationId);
  auditWrite(ctx, "property.gate.log", "gate_log", id, organizationId, { propertyId, visitorName, status, watchlistHit: Boolean(hit) });
  return reply(201, { id, organizationId, status, watchlistHit: Boolean(hit) });
}

function listWatchlist(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, orderBy } = pageParams(ctx.url, { name: "w.subject_name", status: "w.status", expires: "w.expires_at" }, "name");
  const filter = orgFilter(ctx.actor, ctx.url, "w.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  if (ctx.url.searchParams.get("status")) where.push("w.status = ?"), args.push(assertEnum(ctx.url.searchParams.get("status"), ["active", "expired", "removed"], "watchlist status"));
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM watchlist w ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`SELECT w.*, p.name AS property_name FROM watchlist w LEFT JOIN properties p ON p.id = w.property_id
    ${clause} ORDER BY ${orderBy || "w.subject_name ASC"}, w.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => ({
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name || "",
    subjectName: row.subject_name, idReference: row.id_reference || "", phone: row.phone || "", reason: row.reason,
    status: row.status, expiresAt: row.expires_at, approvedBy: row.approved_by, createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  return { items, page, pageSize: limit, total };
}

function createWatchlist(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = ctx.body.propertyId ? assertId(ctx.body.propertyId, "Property") : null;
  const organizationId = propertyId ? parentOrg(ctx.db, "properties", propertyId, "Property") : Number(ctx.body.organizationId);
  if (!Number.isInteger(organizationId) || organizationId < 1) throw new HttpError(400, "Choose a property or organization.");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO watchlist (organization_id, property_id, subject_name, id_reference, phone, reason,
    status, expires_at, approved_by, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    organizationId, propertyId, assertText(ctx.body.subjectName, "Subject name", 120),
    nullableText(ctx.body.idReference, 80, "ID reference"), nullableText(ctx.body.phone, 40, "Phone"),
    assertText(ctx.body.reason, "Reason", 1000), assertEnum(ctx.body.status ?? "active", ["active", "expired", "removed"], "watchlist status"),
    ctx.body.expiresAt ? assertDateTime(ctx.body.expiresAt, "Expires at") : null,
    ctx.actor.id, ctx.actor.id, now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.watchlist.create", "watchlist", id, organizationId, { subjectName: ctx.body.subjectName, propertyId });
  return reply(201, { id, organizationId });
}

function updateWatchlist(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM watchlist WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Watchlist entry not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const status = assertEnum(ctx.body.status, ["active", "expired", "removed"], "watchlist status");
  ctx.db.prepare("UPDATE watchlist SET status = ?, expires_at = ?, approved_by = ?, updated_at = ? WHERE id = ? AND organization_id = ?")
    .run(status, ctx.body.expiresAt === undefined ? row.expires_at : (ctx.body.expiresAt ? assertDateTime(ctx.body.expiresAt, "Expires at") : null),
      ctx.actor.id, nowIso(), row.id, row.organization_id);
  auditWrite(ctx, "property.watchlist.update", "watchlist", row.id, row.organization_id, { status });
  return { ok: true };
}

function listCheckpoints(ctx) {
  requirePropertyStaff(ctx.actor);
  const filter = orgFilter(ctx.actor, ctx.url, "c.organization_id");
  const items = ctx.db.prepare(`SELECT c.*, p.name AS property_name FROM patrol_checkpoints c JOIN properties p ON p.id = c.property_id
    WHERE ${filter.sql} ORDER BY p.name, c.name`).all(...filter.args).map((row) => ({
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name,
    name: row.name, code: row.code, locationNote: row.location_note || "", active: row.active === 1,
    createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  return { items, total: items.length };
}

function createCheckpoint(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.body.propertyId, "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const code = assertText(ctx.body.code, "Checkpoint code", 60);
  if (ctx.db.prepare("SELECT 1 FROM patrol_checkpoints WHERE organization_id = ? AND code = ?").get(organizationId, code)) throw new HttpError(400, "That checkpoint code is already used.");
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO patrol_checkpoints (organization_id, property_id, name, code, location_note, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?)`).run(organizationId, propertyId, assertText(ctx.body.name, "Checkpoint name", 120), code,
    nullableText(ctx.body.locationNote, 500, "Location note"), now, now);
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.patrol.checkpoint.create", "patrol_checkpoint", id, organizationId, { code, propertyId });
  return reply(201, { id, organizationId });
}

function listScans(ctx) {
  requirePropertyStaff(ctx.actor);
  const filter = orgFilter(ctx.actor, ctx.url, "s.organization_id");
  const items = ctx.db.prepare(`SELECT s.*, c.name AS checkpoint_name, u.name AS scanned_by_name FROM patrol_scans s
    JOIN patrol_checkpoints c ON c.id = s.checkpoint_id LEFT JOIN users u ON u.id = s.scanned_by
    WHERE ${filter.sql} ORDER BY s.scanned_at DESC LIMIT 200`).all(...filter.args).map((row) => ({
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, checkpointId: row.checkpoint_id,
    checkpointName: row.checkpoint_name, scannedBy: row.scanned_by_name || "", scannedAt: row.scanned_at,
    latitude: row.latitude, longitude: row.longitude, note: row.note || "",
  }));
  return { items, total: items.length };
}

function createScan(ctx) {
  requirePropertyStaff(ctx.actor);
  const checkpoint = ctx.db.prepare("SELECT * FROM patrol_checkpoints WHERE id = ?").get(assertId(ctx.body.checkpointId, "Checkpoint"));
  if (!checkpoint || checkpoint.active !== 1) throw new HttpError(404, "Checkpoint not found.");
  assertOrgScope(ctx.actor, ctx.url, checkpoint.organization_id);
  const info = ctx.db.prepare(`INSERT INTO patrol_scans (organization_id, property_id, checkpoint_id, scanned_by, scanned_at, latitude, longitude, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(checkpoint.organization_id, checkpoint.property_id, checkpoint.id, ctx.actor.id,
    ctx.body.scannedAt ? assertDateTime(ctx.body.scannedAt, "Scanned at") : nowIso(),
    ctx.body.latitude === undefined || ctx.body.latitude === "" ? null : Number(ctx.body.latitude),
    ctx.body.longitude === undefined || ctx.body.longitude === "" ? null : Number(ctx.body.longitude),
    nullableText(ctx.body.note, 500, "Note"));
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.patrol.scan", "patrol_scan", id, checkpoint.organization_id, { checkpointId: checkpoint.id, propertyId: checkpoint.property_id });
  return reply(201, { id, organizationId: checkpoint.organization_id });
}

function gateSummary(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.url.searchParams.get("propertyId"), "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const passes = ctx.db.prepare("SELECT status, COUNT(*) AS n FROM visitor_passes WHERE organization_id = ? AND property_id = ? GROUP BY status").all(organizationId, propertyId);
  const entries = ctx.db.prepare(`SELECT COUNT(*) AS total, SUM(watchlist_hit) AS hits FROM gate_logs
    WHERE organization_id = ? AND property_id = ? AND event_time >= ?`).get(organizationId, propertyId, new Date(Date.now() - 7 * 86400000).toISOString());
  return {
    asOf: nowIso(), passes: Object.fromEntries(passes.map((row) => [row.status, row.n])),
    weeklyEntries: entries.total || 0, watchlistHits: entries.hits || 0,
    watchlistActive: ctx.db.prepare("SELECT COUNT(*) AS n FROM watchlist WHERE organization_id = ? AND status = 'active'").get(organizationId).n,
  };
}

function residentPassRequest(ctx) {
  const resident = residentForActor(ctx.db, ctx.actor);
  const validFrom = assertDateTime(ctx.body.validFrom, "Valid from");
  const validUntil = assertDateTime(ctx.body.validUntil, "Valid until");
  if (validUntil < validFrom) throw new HttpError(400, "Valid until must be on or after valid from.");
  if (Date.parse(validUntil) - Date.parse(validFrom) > 30 * 86400000) throw new HttpError(400, "A visitor pass may cover at most 30 days.");
  const code = passCode(ctx.db, ctx.actor.organizationId);
  const watchlistHit = ctx.db.prepare(`SELECT 1 FROM watchlist WHERE organization_id = ? AND status = 'active'
    AND (lower(subject_name) = lower(?) OR (phone IS NOT NULL AND phone = ?))`)
    .get(ctx.actor.organizationId, String(ctx.body.visitorName || "").trim(), ctx.body.visitorPhone || null);
  const status = watchlistHit ? "refused" : "planned";
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO visitor_passes (organization_id, property_id, resident_id, visitor_name, visitor_phone,
    vehicle_plate, purpose, valid_from, valid_until, expected_at, pass_code, status, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    ctx.actor.organizationId, resident.property_id, resident.id,
    assertText(ctx.body.visitorName, "Visitor name", 120), nullableText(ctx.body.visitorPhone, 40, "Visitor phone"),
    nullableText(ctx.body.vehiclePlate, 40, "Vehicle plate"), nullableText(ctx.body.purpose, 300, "Purpose"),
    validFrom, validUntil, ctx.body.expectedAt ? assertDateTime(ctx.body.expectedAt, "Expected at") : null,
    code, status, ctx.actor.id, now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.visitor.request", "visitor_pass", id, ctx.actor.organizationId, { propertyId: resident.property_id, watchlistHit: Boolean(watchlistHit) });
  const recipients = staffIds(ctx.db, ["admin"]);
  if (recipients.length) notifyUsers(ctx.db, recipients, {
    title: watchlistHit ? `Visitor pass refused: ${ctx.body.visitorName}` : `Visitor pass requested: ${ctx.body.visitorName}`,
    body: `Unit ${resident.unit_number} · ${validFrom} → ${validUntil}`.slice(0, 500),
    kind: "property", link: "properties?tab=gate", marker: `property-visitor-request:${id}`,
  });
  return reply(201, { passCode: code, status, validFrom, validUntil });
}

export const routes = [
  ["GET", "/api/property/gate/passes", listPasses],
  ["GET", "/api/property/gate/logs", listGateLogs],
  ["GET", "/api/property/gate/watchlist", listWatchlist],
  ["GET", "/api/property/gate/checkpoints", listCheckpoints],
  ["GET", "/api/property/gate/scans", listScans],
  ["GET", "/api/property/gate/summary", gateSummary],
  ["POST", "/api/property/gate/passes", createPass],
  ["POST", "/api/property/gate/requests", residentPassRequest],
  ["POST", "/api/property/gate/logs", createGateLog],
  ["POST", "/api/property/gate/watchlist", createWatchlist],
  ["POST", "/api/property/gate/checkpoints", createCheckpoint],
  ["POST", "/api/property/gate/scans", createScan],
  ["PATCH", "/api/property/gate/passes/:id", updatePass],
  ["PATCH", "/api/property/gate/watchlist/:id", updateWatchlist],
];
