import { getSetting } from "../../db.js";
import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import { notifyUsers, staffIds } from "../../notify.js";
import {
  assertDateTime, assertEnum, assertId, assertText, likePattern, nullableText,
  nowIso, pageParams,
} from "../../validate.js";
import {
  BOOKING_STATUSES, assertOrgScope, auditWrite, money, orgFilter, parentOrg,
  requirePropertyStaff, residentForActor, sameOrgId, writePatch,
} from "./common.js";

function listAmenities(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { name: "a.name", type: "a.amenity_type", property: "p.name" }, "name");
  const filter = orgFilter(ctx.actor, ctx.url, "a.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const propertyId = ctx.url.searchParams.get("propertyId");
  if (propertyId) where.push("a.property_id = ?"), args.push(assertId(propertyId, "Property"));
  if (ctx.url.searchParams.get("active") === "active") where.push("a.active = 1");
  if (q) {
    const pattern = likePattern(q);
    where.push("(a.name LIKE ? ESCAPE '\\' OR a.amenity_type LIKE ? ESCAPE '\\')");
    args.push(pattern, pattern);
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM amenities a JOIN properties p ON p.id = a.property_id ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`SELECT a.*, p.name AS property_name FROM amenities a JOIN properties p ON p.id = a.property_id
    ${clause} ORDER BY ${orderBy || "a.name ASC"}, a.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => ({
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name,
    name: row.name, type: row.amenity_type, capacity: row.capacity, openingHours: row.opening_hours || "",
    feeUgx: row.fee_ugx, rules: row.rules || "", active: row.active === 1,
    createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  return { items, page, pageSize: limit, total };
}

function createAmenity(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.body.propertyId, "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  if (ctx.db.prepare("SELECT 1 FROM amenities WHERE property_id = ? AND name = ?").get(propertyId, assertText(ctx.body.name, "Amenity name", 120))) {
    throw new HttpError(400, "An amenity with that name already exists at this property.");
  }
  const capacity = Number(ctx.body.capacity || 1);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 10000) throw new HttpError(400, "Capacity must be a whole number from 1 to 10,000.");
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO amenities (organization_id, property_id, name, amenity_type, capacity, opening_hours, fee_ugx, rules, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(
    organizationId, propertyId, assertText(ctx.body.name, "Amenity name", 120),
    assertText(ctx.body.type || "other", "Amenity type", 80), capacity,
    nullableText(ctx.body.openingHours, 200, "Opening hours"), money(ctx.body.feeUgx ?? 0, "Fee"),
    nullableText(ctx.body.rules, 2000, "Rules"), now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.amenity.create", "amenity", id, organizationId, { propertyId, name: ctx.body.name });
  return reply(201, { id, organizationId });
}

function updateAmenity(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM amenities WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Amenity not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const changed = writePatch(ctx.db, "amenities", row, ctx.body, [
    ["name", "name", (v) => assertText(v, "Amenity name", 120)],
    ["type", "amenity_type", (v) => assertText(v, "Amenity type", 80)],
    ["capacity", "capacity", (v) => {
      const value = Number(v);
      if (!Number.isInteger(value) || value < 1 || value > 10000) throw new HttpError(400, "Capacity must be a whole number from 1 to 10,000.");
      return value;
    }],
    ["openingHours", "opening_hours", (v) => nullableText(v, 200, "Opening hours")],
    ["feeUgx", "fee_ugx", (v) => money(v, "Fee")],
    ["rules", "rules", (v) => nullableText(v, 2000, "Rules")],
    ["active", "active", (v) => (v === true || v === "1" || v === 1 || v === "true" || v === "on" ? 1 : 0)],
  ], ctx.actor, "property.amenity.update", "amenity");
  return { ok: true, changed };
}

const BOOKING_SELECT = `
  SELECT b.*, a.name AS amenity_name, p.name AS property_name, r.name AS resident_name, u.unit_number
  FROM amenity_bookings b JOIN amenities a ON a.id = b.amenity_id
  JOIN properties p ON p.id = b.property_id LEFT JOIN property_residents r ON r.id = b.resident_id
  LEFT JOIN property_units u ON u.id = r.unit_id
`;

function listBookings(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { title: "b.title", starts: "b.starts_at", status: "b.status", amenity: "a.name" }, "starts");
  const filter = orgFilter(ctx.actor, ctx.url, "b.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const propertyId = ctx.url.searchParams.get("propertyId");
  if (propertyId) where.push("b.property_id = ?"), args.push(assertId(propertyId, "Property"));
  const amenityId = ctx.url.searchParams.get("amenityId");
  if (amenityId) where.push("b.amenity_id = ?"), args.push(assertId(amenityId, "Amenity"));
  const status = ctx.url.searchParams.get("status");
  if (status) where.push("b.status = ?"), args.push(assertEnum(status, BOOKING_STATUSES, "booking status"));
  if (q) {
    const pattern = likePattern(q);
    where.push("(b.title LIKE ? ESCAPE '\\' OR a.name LIKE ? ESCAPE '\\' OR r.name LIKE ? ESCAPE '\\')");
    args.push(...Array(3).fill(pattern));
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM amenity_bookings b JOIN amenities a ON a.id = b.amenity_id LEFT JOIN property_residents r ON r.id = b.resident_id ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`${BOOKING_SELECT} ${clause} ORDER BY ${orderBy || "b.starts_at DESC"}, b.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map(mapBooking);
  return { items, page, pageSize: limit, total };
}

function mapBooking(row) {
  return {
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name,
    amenityId: row.amenity_id, amenityName: row.amenity_name, residentId: row.resident_id,
    residentName: row.resident_name || "", unitNumber: row.unit_number || "", bookedBy: row.booked_by,
    title: row.title, startsAt: row.starts_at, endsAt: row.ends_at, status: row.status,
    feeUgx: row.fee_ugx, notes: row.notes || "", createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function checkConflict(ctx, amenity, startsAt, endsAt, ignoreId = null) {
  const minutes = Number(getSetting(ctx.db, "property_booking_conflict_minutes", "15")) || 15;
  const buffer = minutes * 60000;
  const from = new Date(Date.parse(startsAt) - buffer).toISOString();
  const to = new Date(Date.parse(endsAt) + buffer).toISOString();
  const clash = ctx.db.prepare(`SELECT 1 FROM amenity_bookings WHERE amenity_id = ? AND status IN ('requested','confirmed')
    AND starts_at < ? AND ends_at > ? AND (? IS NULL OR id <> ?)`).get(amenity.id, to, from, ignoreId, ignoreId);
  if (clash) throw new HttpError(400, "This amenity is already booked close to the selected time.");
}

function createBooking(ctx) {
  requirePropertyStaff(ctx.actor);
  const amenity = ctx.db.prepare("SELECT * FROM amenities WHERE id = ?").get(assertId(ctx.body.amenityId, "Amenity"));
  if (!amenity || amenity.active !== 1) throw new HttpError(404, "Amenity not found.");
  assertOrgScope(ctx.actor, ctx.url, amenity.organization_id);
  const propertyId = sameOrgId(ctx.db, "properties", amenity.property_id, amenity.organization_id, "Property");
  const residentId = ctx.body.residentId ? sameOrgId(ctx.db, "property_residents", ctx.body.residentId, amenity.organization_id, "Resident") : null;
  const startsAt = assertDateTime(ctx.body.startsAt, "Starts at");
  const endsAt = assertDateTime(ctx.body.endsAt, "Ends at");
  if (endsAt <= startsAt) throw new HttpError(400, "End time must be after the start time.");
  checkConflict(ctx, amenity, startsAt, endsAt);
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO amenity_bookings (organization_id, property_id, amenity_id, resident_id, booked_by, title,
    starts_at, ends_at, status, fee_ugx, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    amenity.organization_id, propertyId, amenity.id, residentId, ctx.actor.id,
    assertText(ctx.body.title, "Booking title", 160), startsAt, endsAt,
    assertEnum(ctx.body.status ?? "requested", BOOKING_STATUSES, "booking status"),
    ctx.body.feeUgx === undefined ? amenity.fee_ugx : money(ctx.body.feeUgx, "Fee"),
    nullableText(ctx.body.notes, 2000, "Notes"), now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.booking.create", "amenity_booking", id, amenity.organization_id, { amenityId: amenity.id, propertyId, startsAt, endsAt });
  return reply(201, { id, organizationId: amenity.organization_id });
}

function updateBooking(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM amenity_bookings WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Booking not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const status = assertEnum(ctx.body.status, BOOKING_STATUSES, "booking status");
  if (["confirmed", "requested"].includes(status)) {
    const amenity = ctx.db.prepare("SELECT * FROM amenities WHERE id = ?").get(row.amenity_id);
    checkConflict(ctx, amenity, row.starts_at, row.ends_at, row.id);
  }
  ctx.db.prepare("UPDATE amenity_bookings SET status = ?, notes = ?, updated_at = ? WHERE id = ? AND organization_id = ?")
    .run(status, ctx.body.notes === undefined ? row.notes : nullableText(ctx.body.notes, 2000, "Notes"), nowIso(), row.id, row.organization_id);
  auditWrite(ctx, "property.booking.status", "amenity_booking", row.id, row.organization_id, { status });
  return { ok: true };
}

function bookingSummary(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.url.searchParams.get("propertyId"), "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const amenities = ctx.db.prepare("SELECT COUNT(*) AS n FROM amenities WHERE organization_id = ? AND property_id = ? AND active = 1").get(organizationId, propertyId).n;
  const upcoming = ctx.db.prepare(`SELECT COUNT(*) AS n FROM amenity_bookings WHERE organization_id = ? AND property_id = ?
    AND status IN ('requested','confirmed') AND ends_at >= ?`).get(organizationId, propertyId, nowIso()).n;
  return { asOf: nowIso(), amenities, upcomingBookings: upcoming };
}

function residentBookingRequest(ctx) {
  const resident = residentForActor(ctx.db, ctx.actor);
  const reference = String(ctx.body.amenityReference || "");
  const amenityId = /^AM-(\d{6,})$/.exec(reference)?.[1];
  if (!amenityId) throw new HttpError(400, "Choose an amenity from your property.");
  const amenity = ctx.db.prepare("SELECT * FROM amenities WHERE id = ?").get(Number(amenityId));
  if (!amenity || amenity.active !== 1 || amenity.organization_id !== ctx.actor.organizationId || amenity.property_id !== resident.property_id) {
    throw new HttpError(404, "Amenity not found at your residence.");
  }
  const startsAt = assertDateTime(ctx.body.startsAt, "Starts at");
  const endsAt = assertDateTime(ctx.body.endsAt, "Ends at");
  if (endsAt <= startsAt) throw new HttpError(400, "End time must be after the start time.");
  checkConflict(ctx, amenity, startsAt, endsAt);
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO amenity_bookings (organization_id, property_id, amenity_id, resident_id, booked_by, title,
    starts_at, ends_at, status, fee_ugx, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?, ?)`).run(
    amenity.organization_id, amenity.property_id, amenity.id, resident.id, ctx.actor.id,
    assertText(ctx.body.title || `${amenity.name} booking`, "Booking title", 160), startsAt, endsAt,
    amenity.fee_ugx, nullableText(ctx.body.notes, 1000, "Notes"), now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.booking.request", "amenity_booking", id, amenity.organization_id, { amenityId: amenity.id, propertyId: amenity.property_id, startsAt, endsAt });
  const recipients = staffIds(ctx.db, ["admin"]);
  if (recipients.length) notifyUsers(ctx.db, recipients, {
    title: `Amenity request: ${amenity.name}`,
    body: `${resident.name} · Unit ${resident.unit_number} · ${startsAt} → ${endsAt}`.slice(0, 500),
    kind: "property", link: "properties?tab=amenities", marker: `property-booking-request:${id}`,
  });
  return reply(201, { reference: `BK-${String(id).padStart(6, "0")}`, status: "requested", startsAt, endsAt, feeUgx: amenity.fee_ugx });
}

export const routes = [
  ["GET", "/api/property/amenities", listAmenities],
  ["GET", "/api/property/amenities/bookings", listBookings],
  ["GET", "/api/property/amenities/summary", bookingSummary],
  ["POST", "/api/property/amenities", createAmenity],
  ["POST", "/api/property/amenities/bookings", createBooking],
  ["POST", "/api/property/amenities/requests", residentBookingRequest],
  ["PATCH", "/api/property/amenities/:id", updateAmenity],
  ["PATCH", "/api/property/amenities/bookings/:id", updateBooking],
];
