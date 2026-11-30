import { scopeOrgId } from "../../auth.js";
import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import { assertDate, assertEnum, assertId, assertText, likePattern, nullableText, nowIso, pageParams } from "../../validate.js";
import { mustOrg } from "../organizations.js";
import {
  CONTRACT_TYPES, assertOrgScope, auditWrite, money, orgFilter, parentOrg, percent,
  requirePropertyStaff, sameOrgId, writePatch, today,
} from "./common.js";

const VENDOR_FIELDS = [
  ["name", "name", (v) => assertText(v, "Vendor name", 160)],
  ["contactName", "contact_name", (v) => nullableText(v, 120, "Contact name")],
  ["phone", "phone", (v) => nullableText(v, 40, "Phone")],
  ["email", "email", (v) => nullableText(v, 254, "Email")],
  ["trades", "trades", (v) => nullableText(v, 300, "Trades")],
  ["registrationNo", "registration_no", (v) => nullableText(v, 120, "Registration number")],
  ["insuranceExpiry", "insurance_expiry", (v) => assertDate(v, "Insurance expiry")],
  ["licenceExpiry", "licence_expiry", (v) => assertDate(v, "Licence expiry")],
  ["serviceArea", "service_area", (v) => nullableText(v, 200, "Service area")],
  ["availability", "availability", (v) => nullableText(v, 200, "Availability")],
  ["rating", "rating", (v) => percent(v, "Rating", 5) || null],
  ["blacklisted", "blacklisted", (v) => (v === true || v === 1 || v === "1" || v === "true" || v === "on" ? 1 : 0)],
  ["notes", "notes", (v) => nullableText(v, 2000, "Notes")],
  ["active", "active", (v) => (v === true || v === 1 || v === "1" || v === "true" || v === "on" ? 1 : 0)],
];

function listVendors(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { name: "v.name", trade: "v.trades", rating: "v.rating" }, "name");
  const filter = orgFilter(ctx.actor, ctx.url, "v.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const active = ctx.url.searchParams.get("active");
  if (active === "active") where.push("v.active = 1");
  else if (active === "inactive") where.push("v.active = 0");
  const blacklisted = ctx.url.searchParams.get("blacklisted");
  if (blacklisted === "yes") where.push("v.blacklisted = 1");
  if (blacklisted === "no") where.push("v.blacklisted = 0");
  if (q) {
    const pattern = likePattern(q);
    where.push("(v.name LIKE ? ESCAPE '\\' OR v.trades LIKE ? ESCAPE '\\' OR v.contact_name LIKE ? ESCAPE '\\' OR v.registration_no LIKE ? ESCAPE '\\')");
    args.push(...Array(4).fill(pattern));
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM vendors v ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`SELECT v.*, (SELECT COUNT(*) FROM vendor_contracts c WHERE c.vendor_id = v.id AND c.status = 'active') AS active_contracts FROM vendors v ${clause}
    ORDER BY ${orderBy || "v.name ASC"}, v.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => ({
    id: row.id, organizationId: row.organization_id, name: row.name, contactName: row.contact_name || "",
    phone: row.phone || "", email: row.email || "", trades: row.trades || "", registrationNo: row.registration_no || "",
    insuranceExpiry: row.insurance_expiry, licenceExpiry: row.licence_expiry, serviceArea: row.service_area || "",
    availability: row.availability || "", rating: row.rating, blacklisted: row.blacklisted === 1,
    notes: row.notes || "", active: row.active === 1, activeContracts: row.active_contracts || 0,
    createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  return { items, page, pageSize: limit, total };
}

function createVendor(ctx) {
  requirePropertyStaff(ctx.actor);
  const organizationId = scopeOrgId(ctx.actor, ctx.body.organizationId);
  mustOrg(ctx.db, organizationId);
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const name = assertText(ctx.body.name, "Vendor name", 160);
  if (ctx.db.prepare("SELECT 1 FROM vendors WHERE organization_id = ? AND name = ?").get(organizationId, name)) {
    throw new HttpError(400, "A vendor with that name already exists in this organization.");
  }
  const now = nowIso();
  const values = VENDOR_FIELDS.map(([key, , convert]) => ctx.body[key] === undefined ? (key === "active" ? 1 : key === "blacklisted" ? 0 : null) : convert(ctx.body[key]));
  const info = ctx.db.prepare(`INSERT INTO vendors (organization_id, name, contact_name, phone, email, trades, registration_no,
    insurance_expiry, licence_expiry, service_area, availability, rating, blacklisted, notes, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(organizationId, name, ...values.slice(1), now, now);
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.vendor.create", "vendor", id, organizationId, { name });
  return reply(201, { id, organizationId });
}

function updateVendor(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM vendors WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Vendor not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const changed = writePatch(ctx.db, "vendors", row, ctx.body, VENDOR_FIELDS, ctx.actor, "property.vendor.update", "vendor");
  return { ok: true, changed };
}

function listContracts(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { title: "c.title", end: "c.end_date", status: "c.status", vendor: "v.name" }, "end");
  const filter = orgFilter(ctx.actor, ctx.url, "c.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const vendorId = ctx.url.searchParams.get("vendorId");
  if (vendorId) where.push("c.vendor_id = ?"), args.push(assertId(vendorId, "Vendor"));
  const propertyId = ctx.url.searchParams.get("propertyId");
  if (propertyId) where.push("c.property_id = ?"), args.push(assertId(propertyId, "Property"));
  const status = ctx.url.searchParams.get("status");
  if (status) where.push("c.status = ?"), args.push(assertEnum(status, ["active", "expiring", "expired", "cancelled"], "contract status"));
  if (q) {
    const pattern = likePattern(q);
    where.push("(c.title LIKE ? ESCAPE '\\' OR v.name LIKE ? ESCAPE '\\' OR c.scope LIKE ? ESCAPE '\\')");
    args.push(...Array(3).fill(pattern));
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM vendor_contracts c JOIN vendors v ON v.id = c.vendor_id ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`SELECT c.*, v.name AS vendor_name, p.name AS property_name FROM vendor_contracts c
    JOIN vendors v ON v.id = c.vendor_id LEFT JOIN properties p ON p.id = c.property_id
    ${clause} ORDER BY ${orderBy || "c.end_date ASC"}, c.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => ({
    id: row.id, organizationId: row.organization_id, vendorId: row.vendor_id, vendorName: row.vendor_name,
    propertyId: row.property_id, propertyName: row.property_name || "", title: row.title,
    contractType: row.contract_type, startDate: row.start_date, endDate: row.end_date,
    valueUgx: row.value_ugx, scope: row.scope || "", renewalNoticeDays: row.renewal_notice_days,
    status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
    expiringSoon: row.status === "active" && row.end_date <= new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10),
  }));
  return { items, page, pageSize: limit, total };
}

function createContract(ctx) {
  requirePropertyStaff(ctx.actor);
  const vendorId = assertId(ctx.body.vendorId, "Vendor");
  const organizationId = parentOrg(ctx.db, "vendors", vendorId, "Vendor");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  if (ctx.db.prepare("SELECT 1 FROM vendors WHERE id = ? AND blacklisted = 1").get(vendorId)) throw new HttpError(400, "This vendor is blacklisted.");
  const propertyId = ctx.body.propertyId ? sameOrgId(ctx.db, "properties", ctx.body.propertyId, organizationId, "Property") : null;
  const { from, to } = requiredDates(ctx.body);
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO vendor_contracts (organization_id, vendor_id, property_id, title, contract_type,
    start_date, end_date, value_ugx, scope, renewal_notice_days, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    organizationId, vendorId, propertyId, assertText(ctx.body.title, "Contract title", 160),
    assertEnum(ctx.body.contractType ?? "one_off", CONTRACT_TYPES, "contract type"), from, to,
    money(ctx.body.valueUgx ?? 0, "Contract value"), nullableText(ctx.body.scope, 2000, "Scope"),
    ctx.body.renewalNoticeDays === undefined ? 30 : Number(ctx.body.renewalNoticeDays),
    assertEnum(ctx.body.status ?? "active", ["active", "expiring", "expired", "cancelled"], "contract status"), now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.vendor.contract.create", "vendor_contract", id, organizationId, { vendorId, propertyId, title: ctx.body.title });
  return reply(201, { id, organizationId });
}

function updateContract(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM vendor_contracts WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Contract not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const fields = [
    ["title", "title", (v) => assertText(v, "Contract title", 160)],
    ["contractType", "contract_type", (v) => assertEnum(v, CONTRACT_TYPES, "contract type")],
    ["startDate", "start_date", (v) => assertDate(v, "Start date")],
    ["endDate", "end_date", (v) => assertDate(v, "End date")],
    ["valueUgx", "value_ugx", (v) => money(v, "Contract value")],
    ["scope", "scope", (v) => nullableText(v, 2000, "Scope")],
    ["renewalNoticeDays", "renewal_notice_days", (v) => Number(v)],
    ["status", "status", (v) => assertEnum(v, ["active", "expiring", "expired", "cancelled"], "contract status")],
  ];
  if (ctx.body.endDate !== undefined || ctx.body.startDate !== undefined) {
    const from = ctx.body.startDate === undefined ? row.start_date : assertDate(ctx.body.startDate, "Start date");
    const to = ctx.body.endDate === undefined ? row.end_date : assertDate(ctx.body.endDate, "End date");
    if (to < from) throw new HttpError(400, "End date must be on or after the start date.");
  }
  const changed = writePatch(ctx.db, "vendor_contracts", row, ctx.body, fields, ctx.actor, "property.vendor.contract.update", "vendor_contract");
  return { ok: true, changed };
}

function vendorSummary(ctx) {
  requirePropertyStaff(ctx.actor);
  const vendorId = assertId(ctx.url.searchParams.get("vendorId"), "Vendor");
  const organizationId = parentOrg(ctx.db, "vendors", vendorId, "Vendor");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const jobs = ctx.db.prepare(`SELECT COUNT(*) AS total, AVG(satisfaction_rating) AS rating, SUM(actual_cost_ugx) AS spend
    FROM maintenance_schedules WHERE organization_id = ? AND vendor_id = ?`).get(organizationId, vendorId);
  const contracts = ctx.db.prepare("SELECT COUNT(*) AS total FROM vendor_contracts WHERE organization_id = ? AND vendor_id = ? AND status IN ('active','expiring')").get(organizationId, vendorId);
  return {
    asOf: nowIso(), jobs: jobs.total || 0, activeContracts: contracts.total || 0,
    averageRating: jobs.rating ? Math.round(jobs.rating * 10) / 10 : null,
    recordedSpendUgx: jobs.spend || 0, lastReviewed: today(),
  };
}

function requiredDates(body) {
  const from = assertDate(body.startDate, "Start date");
  const to = assertDate(body.endDate, "End date");
  if (to < from) throw new HttpError(400, "End date must be on or after the start date.");
  return { from, to };
}

export const routes = [
  ["GET", "/api/property/vendors", listVendors],
  ["GET", "/api/property/vendors/contracts", listContracts],
  ["GET", "/api/property/vendors/summary", vendorSummary],
  ["POST", "/api/property/vendors", createVendor],
  ["POST", "/api/property/vendors/contracts", createContract],
  ["PATCH", "/api/property/vendors/:id", updateVendor],
  ["PATCH", "/api/property/vendors/contracts/:id", updateContract],
];
