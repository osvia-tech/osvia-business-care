import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import {
  addDays, assertDateTime, assertEnum, assertId, assertText, likePattern, nullableText,
  nowIso, optionalDate, pageParams,
} from "../../validate.js";
import { transaction } from "../../db.js";
import {
  LEASE_STATUSES, OCCUPANCY_EVENTS, assertOrgScope, auditWrite,
  money, orgFilter, parentOrg, percent, requirePropertyStaff, sameOrgId, today,
} from "./common.js";

const LEASE_SELECT = `
  SELECT l.*, p.name AS property_name, u.unit_number, r.name AS resident_name, r.email AS resident_email,
         b.name AS building_name, f.name AS floor_name
  FROM leases l
  JOIN properties p ON p.id = l.property_id AND p.organization_id = l.organization_id
  JOIN property_units u ON u.id = l.unit_id AND u.organization_id = l.organization_id
  JOIN property_residents r ON r.id = l.resident_id AND r.organization_id = l.organization_id
  JOIN property_floors f ON f.id = u.floor_id AND f.organization_id = u.organization_id
  JOIN property_buildings b ON b.id = f.building_id AND b.organization_id = f.organization_id
`;

function mapLease(row) {
  return {
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id,
    propertyName: row.property_name, unitId: row.unit_id, unitNumber: row.unit_number,
    residentId: row.resident_id, residentName: row.resident_name, residentEmail: row.resident_email,
    location: `${row.property_name} / ${row.building_name} / ${row.floor_name} / Unit ${row.unit_number}`,
    leaseNumber: row.lease_number, startDate: row.start_date, endDate: row.end_date,
    rentUgx: row.rent_ugx, depositUgx: row.deposit_ugx, noticeDays: row.notice_days,
    escalationPercent: row.escalation_percent, renewalDate: row.renewal_date, status: row.status,
    documentReference: row.document_reference || "", notes: row.notes || "",
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function listLeases(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, {
    status: "l.status", start: "l.start_date", end: "l.end_date", rent: "l.rent_ugx",
    lease: "l.lease_number", property: "p.name", resident: "r.name", unit: "u.unit_number",
  }, "start");
  const filter = orgFilter(ctx.actor, ctx.url, "l.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  for (const [param, column] of [["propertyId", "l.property_id"], ["unitId", "l.unit_id"], ["residentId", "l.resident_id"]]) {
    const value = ctx.url.searchParams.get(param);
    if (value) where.push(`${column} = ?`), args.push(assertId(value, param));
  }
  const status = ctx.url.searchParams.get("status");
  if (status) where.push("l.status = ?"), args.push(assertEnum(status, LEASE_STATUSES, "lease status"));
  if (q) {
    const pattern = likePattern(q);
    where.push("(l.lease_number LIKE ? ESCAPE '\\' OR r.name LIKE ? ESCAPE '\\' OR r.email LIKE ? ESCAPE '\\' OR u.unit_number LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')");
    args.push(...Array(5).fill(pattern));
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM leases l JOIN properties p ON p.id = l.property_id JOIN property_units u ON u.id = l.unit_id JOIN property_residents r ON r.id = l.resident_id ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`${LEASE_SELECT} ${clause} ORDER BY ${orderBy || "l.start_date DESC"}, l.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map(mapLease);
  return { items, page, pageSize: limit, total };
}

function createLease(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.body.propertyId, "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const unitId = sameOrgId(ctx.db, "property_units", ctx.body.unitId, organizationId, "Unit");
  const residentId = sameOrgId(ctx.db, "property_residents", ctx.body.residentId, organizationId, "Resident");
  const leaseNumber = assertText(ctx.body.leaseNumber, "Lease number", 80);
  if (ctx.db.prepare("SELECT 1 FROM leases WHERE organization_id = ? AND lease_number = ?").get(organizationId, leaseNumber)) {
    throw new HttpError(400, "That lease number is already used in this organization.");
  }
  const startDate = assertText(ctx.body.startDate, "Start date", 10);
  const endDate = optionalDate(ctx.body.endDate, "End date");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new HttpError(400, "Start date must be a YYYY-MM-DD date.");
  if (endDate && endDate < startDate) throw new HttpError(400, "End date must be on or after the start date.");
  const status = assertEnum(ctx.body.status ?? "draft", LEASE_STATUSES, "lease status");
  const noticeDays = ctx.body.noticeDays === undefined ? 30 : Number(ctx.body.noticeDays);
  if (!Number.isInteger(noticeDays) || noticeDays < 1 || noticeDays > 365) throw new HttpError(400, "Notice days must be a whole number from 1 to 365.");
  const now = nowIso();
  const id = transaction(ctx.db, () => {
    const info = ctx.db.prepare(`INSERT INTO leases (
      organization_id, property_id, unit_id, resident_id, lease_number, start_date, end_date, rent_ugx,
      deposit_ugx, notice_days, escalation_percent, renewal_date, status, document_reference, notes,
      created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      organizationId, propertyId, unitId, residentId, leaseNumber, startDate, endDate,
      money(ctx.body.rentUgx ?? 0, "Monthly rent"), money(ctx.body.depositUgx ?? 0, "Deposit"), noticeDays,
      percent(ctx.body.escalationPercent, "Escalation percent"), optionalDate(ctx.body.renewalDate, "Renewal date"),
      status, nullableText(ctx.body.documentReference, 200, "Document reference"),
      nullableText(ctx.body.notes, 2000, "Notes"), ctx.actor.id, now, now,
    );
    const leaseId = Number(info.lastInsertRowid);
    ctx.db.prepare("INSERT INTO lease_parties (organization_id, lease_id, resident_id, party_role, created_at) VALUES (?, ?, ?, 'primary', ?)")
      .run(organizationId, leaseId, residentId, now);
    if (status === "active") {
      ctx.db.prepare("UPDATE property_units SET status = 'occupied', usage_type = 'tenant', updated_at = ? WHERE id = ? AND organization_id = ?").run(now, unitId, organizationId);
      ctx.db.prepare("UPDATE property_residents SET status = 'active', updated_at = ? WHERE id = ? AND organization_id = ?").run(now, residentId, organizationId);
    }
    for (const event of status === "active" ? ["lease_start", "move_in"] : ["lease_start"]) {
      ctx.db.prepare(`INSERT INTO occupancy_history (organization_id, property_id, unit_id, resident_id, lease_id, event_type, effective_date, note, recorded_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(organizationId, propertyId, unitId, residentId, leaseId, event, startDate, `Created with lease ${leaseNumber}`, ctx.actor.id, now);
    }
    auditWrite(ctx, "property.lease.create", "lease", leaseId, organizationId, { leaseNumber, propertyId, unitId, residentId, status });
    return leaseId;
  });
  return reply(201, { id, organizationId, leaseNumber });
}

function updateLease(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM leases WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Lease not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const status = ctx.body.status === undefined ? row.status : assertEnum(ctx.body.status, LEASE_STATUSES, "lease status");
  const endDate = ctx.body.endDate === undefined ? row.end_date : optionalDate(ctx.body.endDate, "End date");
  if (endDate && endDate < row.start_date) throw new HttpError(400, "End date must be on or after the start date.");
  const now = nowIso();
  transaction(ctx.db, () => {
    ctx.db.prepare(`UPDATE leases SET status = ?, end_date = ?, renewal_date = ?, rent_ugx = ?, escalation_percent = ?, notes = ?, updated_at = ?
      WHERE id = ? AND organization_id = ?`).run(
      status, endDate,
      ctx.body.renewalDate === undefined ? row.renewal_date : optionalDate(ctx.body.renewalDate, "Renewal date"),
      ctx.body.rentUgx === undefined ? row.rent_ugx : money(ctx.body.rentUgx, "Monthly rent"),
      ctx.body.escalationPercent === undefined ? row.escalation_percent : percent(ctx.body.escalationPercent, "Escalation percent"),
      ctx.body.notes === undefined ? row.notes : nullableText(ctx.body.notes, 2000, "Notes"),
      now, row.id, row.organization_id,
    );
    if (["terminated", "expired"].includes(status)) {
      const other = ctx.db.prepare("SELECT 1 FROM leases WHERE unit_id = ? AND organization_id = ? AND status = 'active' AND id <> ?").get(row.unit_id, row.organization_id, row.id);
      if (!other) ctx.db.prepare("UPDATE property_units SET status = 'vacant', usage_type = 'vacant', updated_at = ? WHERE id = ? AND organization_id = ?").run(now, row.unit_id, row.organization_id);
      ctx.db.prepare(`INSERT INTO occupancy_history (organization_id, property_id, unit_id, resident_id, lease_id, event_type, effective_date, note, recorded_by, created_at)
        VALUES (?, ?, ?, ?, ?, 'lease_end', ?, ?, ?, ?)`).run(row.organization_id, row.property_id, row.unit_id, row.resident_id, row.id, today(), `Lease marked ${status}`, ctx.actor.id, now);
    }
    auditWrite(ctx, "property.lease.update", "lease", row.id, row.organization_id, { status, endDate });
  });
  return { ok: true };
}

function listOccupancy(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, orderBy } = pageParams(ctx.url, { date: "h.effective_date", event: "h.event_type", resident: "r.name" }, "date");
  const filter = orgFilter(ctx.actor, ctx.url, "h.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  for (const [param, column] of [["propertyId", "h.property_id"], ["unitId", "h.unit_id"], ["residentId", "h.resident_id"]]) {
    const value = ctx.url.searchParams.get(param);
    if (value) where.push(`${column} = ?`), args.push(assertId(value, param));
  }
  const event = ctx.url.searchParams.get("event");
  if (event) where.push("h.event_type = ?"), args.push(assertEnum(event, OCCUPANCY_EVENTS, "occupancy event"));
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM occupancy_history h JOIN property_residents r ON r.id = h.resident_id ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`SELECT h.*, r.name AS resident_name, u.unit_number, p.name AS property_name FROM occupancy_history h
    JOIN property_residents r ON r.id = h.resident_id JOIN property_units u ON u.id = h.unit_id JOIN properties p ON p.id = h.property_id
    ${clause} ORDER BY ${orderBy || "h.effective_date DESC"}, h.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => ({
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name,
    unitId: row.unit_id, unitNumber: row.unit_number, residentId: row.resident_id, residentName: row.resident_name,
    leaseId: row.lease_id, event: row.event_type, effectiveDate: row.effective_date, note: row.note || "",
    createdAt: row.created_at,
  }));
  return { items, page, pageSize: limit, total };
}

function createOccupancy(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.body.propertyId, "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const unitId = sameOrgId(ctx.db, "property_units", ctx.body.unitId, organizationId, "Unit");
  const residentId = sameOrgId(ctx.db, "property_residents", ctx.body.residentId, organizationId, "Resident");
  const event = assertEnum(ctx.body.eventType, OCCUPANCY_EVENTS, "occupancy event");
  const effectiveDate = assertText(ctx.body.effectiveDate, "Effective date", 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) throw new HttpError(400, "Effective date must be a YYYY-MM-DD date.");
  let leaseId = null;
  if (ctx.body.leaseId) leaseId = sameOrgId(ctx.db, "leases", ctx.body.leaseId, organizationId, "Lease");
  const now = nowIso();
  const id = transaction(ctx.db, () => {
    const info = ctx.db.prepare(`INSERT INTO occupancy_history (organization_id, property_id, unit_id, resident_id, lease_id, event_type, effective_date, note, recorded_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(organizationId, propertyId, unitId, residentId, leaseId, event, effectiveDate,
      nullableText(ctx.body.note, 1000, "Note"), ctx.actor.id, now);
    if (event === "move_in") ctx.db.prepare("UPDATE property_units SET status = 'occupied', usage_type = 'tenant', updated_at = ? WHERE id = ? AND organization_id = ?").run(now, unitId, organizationId);
    if (event === "move_out") ctx.db.prepare("UPDATE property_units SET status = 'vacant', usage_type = 'vacant', updated_at = ? WHERE id = ? AND organization_id = ?").run(now, unitId, organizationId);
    if (["move_in", "move_out"].includes(event)) {
      ctx.db.prepare("UPDATE property_residents SET status = ?, move_out_date = ?, updated_at = ? WHERE id = ? AND organization_id = ?")
        .run(event === "move_in" ? "active" : "moved_out", event === "move_out" ? effectiveDate : null, now, residentId, organizationId);
    }
    auditWrite(ctx, "property.occupancy.record", "occupancy_history", Number(info.lastInsertRowid), organizationId, { event, unitId, residentId });
    return Number(info.lastInsertRowid);
  });
  return reply(201, { id, organizationId });
}

function tenancySummary(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.url.searchParams.get("propertyId"), "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const leases = ctx.db.prepare("SELECT status, COUNT(*) AS n FROM leases WHERE organization_id = ? AND property_id = ? GROUP BY status").all(organizationId, propertyId);
  const units = ctx.db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'vacant' THEN 1 ELSE 0 END) AS vacant FROM property_units u
    JOIN property_floors f ON f.id = u.floor_id JOIN property_buildings b ON b.id = f.building_id
    WHERE u.organization_id = ? AND b.property_id = ?`).get(organizationId, propertyId);
  return {
    asOf: nowIso(),
    leases: Object.fromEntries(leases.map((row) => [row.status, row.n])),
    units: units.total || 0,
    vacantUnits: units.vacant || 0,
    expiringSoon: ctx.db.prepare("SELECT COUNT(*) AS n FROM leases WHERE organization_id = ? AND property_id = ? AND status = 'active' AND end_date BETWEEN ? AND ?")
      .get(organizationId, propertyId, today(), addDays(today(), 60)).n,
  };
}

export const routes = [
  ["GET", "/api/property/tenancy/leases", listLeases],
  ["GET", "/api/property/tenancy/occupancy", listOccupancy],
  ["GET", "/api/property/tenancy/summary", tenancySummary],
  ["POST", "/api/property/tenancy/leases", createLease],
  ["POST", "/api/property/tenancy/occupancy", createOccupancy],
  ["PATCH", "/api/property/tenancy/leases/:id", updateLease],
];
