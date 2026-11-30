import { isStaff } from "../../auth.js";
import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import { customerAdminIds, notifyUsers, staffIds } from "../../notify.js";
import {
  assertDateTime, assertEnum, assertId, assertText, likePattern,
  nowIso, pageParams,
} from "../../validate.js";
import {
  ANNOUNCEMENT_PRIORITIES, AUDIENCES, assertOrgScope, auditWrite, orgFilter,
  parentOrg, requirePropertyStaff, residentForActor, sameOrgId, today, writePatch,
} from "./common.js";

const ANNOUNCEMENT_SELECT = `
  SELECT a.*, p.name AS property_name, u.unit_number FROM announcements a
  LEFT JOIN properties p ON p.id = a.property_id LEFT JOIN property_units u ON u.id = a.unit_id
`;

function announcementReference(id) {
  return `AN-${String(id).padStart(6, "0")}`;
}

function mapAnnouncement(row) {
  return {
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name || "",
    unitId: row.unit_id, unitNumber: row.unit_number || "", title: row.title, body: row.body,
    audience: row.audience, priority: row.priority, pinned: row.pinned === 1,
    publishAt: row.publish_at, expiresAt: row.expires_at, createdBy: row.created_by,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function audienceAllowed(row, actor, resident) {
  if (row.audience === "staff") return isStaff(actor);
  if (isStaff(actor)) return true;
  if (!resident) return row.audience === "all";
  if (row.audience === "all") return true;
  if (row.audience === "tenants") return resident.resident_type === "tenant" || resident.resident_type === "household_member";
  if (row.audience === "owners") return resident.resident_type === "owner";
  if (row.audience === "unit") return row.unit_id === resident.unit_id;
  return false;
}

function residentFor(ctx) {
  return residentForActor(ctx.db, ctx.actor);
}

function listAnnouncements(ctx) {
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { title: "a.title", published: "a.publish_at", priority: "a.priority" }, "published");
  const filter = orgFilter(ctx.actor, ctx.url, "a.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  let resident = null;
  if (!isStaff(ctx.actor)) {
    resident = residentFor(ctx);
    where.push("a.publish_at <= ?"), args.push(nowIso());
    where.push("(a.expires_at IS NULL OR a.expires_at >= ?)"), args.push(nowIso());
  }
  const propertyId = ctx.url.searchParams.get("propertyId");
  if (propertyId) where.push("a.property_id = ?"), args.push(assertId(propertyId, "Property"));
  if (q) {
    const pattern = likePattern(q);
    where.push("(a.title LIKE ? ESCAPE '\\' OR a.body LIKE ? ESCAPE '\\')");
    args.push(pattern, pattern);
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const all = ctx.db.prepare(`${ANNOUNCEMENT_SELECT} ${clause} ORDER BY ${orderBy || "a.pinned DESC, a.publish_at DESC"}, a.id LIMIT 500`).all(...args);
  const visible = all.filter((row) => audienceAllowed(row, ctx.actor, resident));
  const total = visible.length;
  const items = visible.slice(offset, offset + limit).map(mapAnnouncement);
  if (!isStaff(ctx.actor)) {
    return {
      items: items.map(({ id, organizationId, propertyId, unitId, createdBy, ...publicFields }) => ({ reference: announcementReference(id), ...publicFields })),
      page, pageSize: limit, total,
    };
  }
  return { items, page, pageSize: limit, total };
}

function createAnnouncement(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = ctx.body.propertyId ? assertId(ctx.body.propertyId, "Property") : null;
  const unitId = ctx.body.unitId ? assertId(ctx.body.unitId, "Unit") : null;
  let organizationId = null;
  if (propertyId) organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  if (unitId) {
    organizationId ||= parentOrg(ctx.db, "property_units", unitId, "Unit");
    unitId = sameOrgId(ctx.db, "property_units", unitId, organizationId, "Unit");
  }
  if (!organizationId) throw new HttpError(400, "Choose a property or unit for this announcement.");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const publishAt = assertDateTime(ctx.body.publishAt, "Publish at");
  const expiresAt = ctx.body.expiresAt ? assertDateTime(ctx.body.expiresAt, "Expires at") : null;
  if (expiresAt && expiresAt < publishAt) throw new HttpError(400, "Expiry must be on or after publish time.");
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO announcements (organization_id, property_id, unit_id, title, body, audience, priority,
    pinned, publish_at, expires_at, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    organizationId, propertyId, unitId, assertText(ctx.body.title, "Title", 200),
    assertText(ctx.body.body, "Message", 8000), assertEnum(ctx.body.audience ?? "all", AUDIENCES, "audience"),
    assertEnum(ctx.body.priority ?? "normal", ANNOUNCEMENT_PRIORITIES, "priority"),
    ctx.body.pinned ? 1 : 0, publishAt, expiresAt, ctx.actor.id, now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.announcement.create", "announcement", id, organizationId, { propertyId, unitId, audience: ctx.body.audience || "all" });
  if (publishAt <= now && ctx.body.audience !== "staff") {
    const recipients = [...new Set([...customerAdminIds(ctx.db, organizationId), ...staffIds(ctx.db, ["admin"])])];
    notifyUsers(ctx.db, recipients, {
      title: ctx.body.priority === "emergency" ? `Emergency notice: ${ctx.body.title}` : ctx.body.title,
      body: String(ctx.body.body).slice(0, 500), kind: "property", link: "properties?tab=communication",
      marker: `property-announcement:${id}`,
    });
  }
  return reply(201, { id, organizationId });
}

function updateAnnouncement(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM announcements WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Announcement not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const changed = writePatch(ctx.db, "announcements", row, ctx.body, [
    ["title", "title", (v) => assertText(v, "Title", 200)],
    ["body", "body", (v) => assertText(v, "Message", 8000)],
    ["audience", "audience", (v) => assertEnum(v, AUDIENCES, "audience")],
    ["priority", "priority", (v) => assertEnum(v, ANNOUNCEMENT_PRIORITIES, "priority")],
    ["pinned", "pinned", (v) => (v === true || v === 1 || v === "1" || v === "true" || v === "on" ? 1 : 0)],
    ["publishAt", "publish_at", (v) => assertDateTime(v, "Publish at")],
    ["expiresAt", "expires_at", (v) => v ? assertDateTime(v, "Expires at") : null],
  ], ctx.actor, "property.announcement.update", "announcement");
  return { ok: true, changed };
}

function recordReceipt(ctx) {
  if (isStaff(ctx.actor)) throw new HttpError(403, "Resident access only.");
  const resident = residentFor(ctx);
  const reference = ctx.url.searchParams.get("reference");
  const rawId = reference ? /^AN-(\d{6,})$/.exec(reference)?.[1] : ctx.params.id;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Choose an announcement to mark as read.");
  const announcement = ctx.db.prepare("SELECT * FROM announcements WHERE id = ?").get(id);
  if (!announcement || announcement.organization_id !== ctx.actor.organizationId) throw new HttpError(404, "Announcement not found.");
  if (!audienceAllowed(announcement, ctx.actor, resident)) throw new HttpError(404, "Announcement not found.");
  ctx.db.prepare(`INSERT INTO announcement_receipts (organization_id, announcement_id, user_id, read_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(announcement_id, user_id) DO UPDATE SET read_at = excluded.read_at`)
    .run(ctx.actor.organizationId, announcement.id, ctx.actor.id, nowIso());
  return { ok: true };
}

function residentDashboard(ctx) {
  if (isStaff(ctx.actor)) throw new HttpError(403, "Resident access only.");
  const resident = residentFor(ctx);
  const org = ctx.actor.organizationId;
  const leases = ctx.db.prepare(`SELECT lease_number, start_date, end_date, rent_ugx, status FROM leases
    WHERE organization_id = ? AND resident_id = ? ORDER BY start_date DESC LIMIT 10`).all(org, resident.id)
    .map((row) => ({ leaseNumber: row.lease_number, startDate: row.start_date, endDate: row.end_date, rentUgx: row.rent_ugx, status: row.status }));
  const charges = ctx.db.prepare(`SELECT reference, charge_type, amount_ugx, due_date, status FROM property_charges
    WHERE organization_id = ? AND resident_id = ? ORDER BY due_date DESC LIMIT 20`).all(org, resident.id)
    .map((row) => ({ reference: row.reference || `${row.charge_type} charge`, type: row.charge_type, amountUgx: row.amount_ugx, dueDate: row.due_date, status: row.status }));
  const bookings = ctx.db.prepare(`SELECT b.title, b.starts_at, b.ends_at, b.status, a.name AS amenity_name FROM amenity_bookings b
    JOIN amenities a ON a.id = b.amenity_id WHERE b.organization_id = ? AND b.resident_id = ? AND b.ends_at >= ?
    ORDER BY b.starts_at LIMIT 20`).all(org, resident.id, nowIso())
    .map((row) => ({ title: row.title, amenity: row.amenity_name, startsAt: row.starts_at, endsAt: row.ends_at, status: row.status }));
  const passes = ctx.db.prepare(`SELECT visitor_name, pass_code, valid_from, valid_until, status FROM visitor_passes
    WHERE organization_id = ? AND resident_id = ? AND valid_until >= ? ORDER BY valid_from LIMIT 20`).all(org, resident.id, nowIso())
    .map((row) => ({ visitorName: row.visitor_name, passCode: row.pass_code, validFrom: row.valid_from, validUntil: row.valid_until, status: row.status }));
  const amenities = ctx.db.prepare(`SELECT id, name, capacity, opening_hours, fee_ugx, rules FROM amenities
    WHERE organization_id = ? AND property_id = ? AND active = 1 ORDER BY name LIMIT 50`).all(org, resident.property_id)
    .map((row) => ({ reference: `AM-${String(row.id).padStart(6, "0")}`, name: row.name, capacity: row.capacity, openingHours: row.opening_hours || "", feeUgx: row.fee_ugx, rules: row.rules || "" }));
  const documents = ctx.db.prepare(`SELECT d.title, d.category, d.reference, d.expires_at FROM property_documents d
    WHERE d.organization_id = ? AND d.access_role IN ('community','resident','public')
      AND (d.unit_id IS NULL OR d.unit_id = ?) ORDER BY d.title LIMIT 20`).all(org, resident.unit_id)
    .map((row) => ({ title: row.title, category: row.category, reference: row.reference || "", expiresAt: row.expires_at }));
  const announcements = ctx.db.prepare(`SELECT id, title, body, priority, publish_at, expires_at, audience, unit_id FROM announcements
    WHERE organization_id = ? AND publish_at <= ? AND (expires_at IS NULL OR expires_at >= ?)
    ORDER BY pinned DESC, publish_at DESC LIMIT 50`).all(org, nowIso(), nowIso())
    .filter((row) => audienceAllowed(row, ctx.actor, resident))
    .slice(0, 20)
    .map((row) => ({ reference: announcementReference(row.id), title: row.title, body: row.body, priority: row.priority, publishedAt: row.publish_at, expiresAt: row.expires_at }));
  return {
    asOf: today(), propertyName: resident.property_name, unitNumber: resident.unit_number,
    residentName: resident.name, leases, charges, bookings, passes, amenities, documents, announcements,
  };
}

export const routes = [
  ["GET", "/api/property/communications/announcements", listAnnouncements],
  ["GET", "/api/property/communications/dashboard", residentDashboard],
  ["POST", "/api/property/communications/announcements", createAnnouncement],
  ["POST", "/api/property/communications/announcements/receipt", recordReceipt],
  ["POST", "/api/property/communications/announcements/:id/receipt", recordReceipt],
  ["PATCH", "/api/property/communications/announcements/:id", updateAnnouncement],
];
