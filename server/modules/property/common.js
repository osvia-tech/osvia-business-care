import { assertOrgAccess, isStaff, requireStaff, scopeOrgId } from "../../auth.js";
import { audit } from "../../db.js";
import { HttpError } from "../../errors.js";
import { assertEnum, assertId, assertInt, assertText, nullableText, optionalDate } from "../../validate.js";

export const PROPERTY_TYPES = ["residential", "commercial", "industrial", "mixed_use", "other"];
export const ASSET_CATEGORIES = ["hvac", "electrical", "plumbing", "fire_safety", "security", "elevator", "water", "backup_power", "network", "other"];
export const CONDITIONS = ["good", "fair", "poor", "unknown"];
export const OPERATIONAL = ["in_service", "maintenance", "out_of_service", "retired"];
export const RESIDENT_TYPES = ["owner", "tenant", "household_member"];
export const RESIDENT_STATUSES = ["active", "pending", "moved_out"];
export const LEASE_STATUSES = ["draft", "active", "pending", "expired", "terminated"];
export const OCCUPANCY_EVENTS = ["move_in", "move_out", "transfer", "lease_start", "lease_end"];
export const CONTRACT_TYPES = ["amc", "sla", "one_off", "framework"];
export const INSPECTION_TYPES = ["fire", "electrical", "lift", "generator", "water", "safety", "routine", "handover", "other"];
export const INSPECTION_RESULTS = ["pending", "pass", "fail", "not_applicable"];
export const FINDING_SEVERITIES = ["low", "medium", "high", "critical"];
export const FINDING_STATUSES = ["open", "in_progress", "closed"];
export const VISITOR_STATUSES = ["planned", "active", "completed", "cancelled", "refused"];
export const GATE_DIRECTIONS = ["in", "out"];
export const GATE_STATUSES = ["allowed", "refused", "overstay"];
export const BOOKING_STATUSES = ["requested", "confirmed", "cancelled", "completed"];
export const DOCUMENT_CATEGORIES = ["deed", "lease", "bylaw", "contract", "insurance", "invoice", "permit", "policy", "other"];
export const DOCUMENT_ACCESS = ["staff", "community", "resident", "public"];
export const UTILITY_TYPES = ["water", "electricity", "gas", "solar", "waste"];
export const METER_UNITS = ["kwh", "litres", "m3", "units"];
export const CHARGE_TYPES = ["levy", "rent", "water", "electricity", "sinking_fund", "penalty", "other"];
export const CHARGE_BASES = ["equal", "unit_factor", "floor_area", "meter", "manual"];
export const CHARGE_STATUSES = ["draft", "issued", "paid", "void"];
export const AUDIENCES = ["all", "owners", "tenants", "unit", "staff"];
export const ANNOUNCEMENT_PRIORITIES = ["normal", "important", "emergency"];

export function requirePropertyStaff(actor) {
  requireStaff(actor);
}

export function requestedOrg(actor, url) {
  const requested = url?.searchParams?.get("organizationId");
  return requested ? scopeOrgId(actor, requested) : null;
}

export function orgFilter(actor, url, column = "x.organization_id") {
  if (!isStaff(actor)) return { sql: `${column} = ?`, args: [actor.organizationId] };
  const requested = requestedOrg(actor, url);
  if (!requested) return { sql: "1 = 1", args: [] };
  assertOrgAccess(actor, requested);
  return { sql: `${column} = ?`, args: [requested] };
}

export function residentForActor(db, actor) {
  if (isStaff(actor)) throw new HttpError(403, "Resident access only.");
  const resident = db.prepare(`SELECT r.*, u.unit_number, p.id AS property_id, p.name AS property_name,
    b.name AS building_name, f.name AS floor_name
    FROM property_residents r
    JOIN property_units u ON u.id = r.unit_id AND u.active = 1
    JOIN property_floors f ON f.id = u.floor_id AND f.active = 1
    JOIN property_buildings b ON b.id = f.building_id AND b.active = 1
    JOIN properties p ON p.id = b.property_id AND p.active = 1
    WHERE r.organization_id = ? AND lower(r.email) = lower(?) AND r.status = 'active'
    ORDER BY r.id LIMIT 1`).get(actor.organizationId, actor.email);
  if (!resident) throw new HttpError(404, "No active residence record matches your account email.");
  return resident;
}

export function assertOrgScope(actor, url, organizationId) {
  assertOrgAccess(actor, organizationId);
  const requested = requestedOrg(actor, url);
  if (requested && requested !== organizationId) throw new HttpError(404, "Not found.");
}

export function parentOrg(db, table, id, label, { activeOnly = false } = {}) {
  const row = db.prepare(`SELECT organization_id${activeOnly ? ", active" : ""} FROM ${table} WHERE id = ?`).get(assertId(id, label));
  if (!row || (activeOnly && row.active !== 1)) throw new HttpError(404, `${label} not found.`);
  return row.organization_id;
}

export function rowForOrg(db, table, id, organizationId, label) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND organization_id = ?`).get(assertId(id, label), organizationId);
  if (!row) throw new HttpError(404, `${label} not found.`);
  return row;
}

export function sameOrgId(db, table, id, organizationId, label, { activeOnly = false } = {}) {
  const value = assertId(id, label);
  if (parentOrg(db, table, value, label, { activeOnly }) !== organizationId) throw new HttpError(400, `Choose a ${label.toLowerCase()} from the same organization.`);
  return value;
}

export function money(value, label = "Amount", max = 1_000_000_000) {
  return assertInt(value, label, 0, max);
}

export function percent(value, label, max = 100) {
  if (value === undefined || value === null || value === "") return 0;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > max) throw new HttpError(400, `${label} must be from 0 to ${max}.`);
  return Math.round(number * 100) / 100;
}

export function dateWindow(body, startKey, endKey, startLabel, endLabel) {
  const from = optionalDate(body[startKey], startLabel);
  const to = optionalDate(body[endKey], endLabel);
  if (from && to && to < from) throw new HttpError(400, `${endLabel} must be on or after ${startLabel}.`);
  return { from, to };
}

export function requiredDateWindow(body, startKey, endKey, startLabel, endLabel) {
  const from = optionalDate(body[startKey], startLabel);
  const to = optionalDate(body[endKey], endLabel);
  if (!from || !to) throw new HttpError(400, `${startLabel} and ${endLabel} are required.`);
  if (to < from) throw new HttpError(400, `${endLabel} must be on or after ${startLabel}.`);
  return { from, to };
}

export function auditWrite(ctx, action, entityType, entityId, organizationId, detail = {}) {
  audit(ctx.db, ctx.actor.id, action, entityType, entityId, organizationId, detail, ctx.actor.ip);
}

export function writePatch(db, table, row, body, fields, actor, event, entityType) {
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
  if (!assignments.length) throw new HttpError(400, "Provide at least one field to update.");
  assignments.push("updated_at = ?");
  values.push(new Date().toISOString(), row.id);
  db.prepare(`UPDATE ${table} SET ${assignments.join(", ")} WHERE id = ? AND organization_id = ?`).run(...values, row.id, row.organization_id);
  if (actor) audit(db, actor.id, event, entityType, row.id, row.organization_id, { changed }, actor.ip);
  return changed;
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}

export function enumValue(value, allowed, fallback, label) {
  if (value === undefined || value === null || value === "") return fallback;
  return assertEnum(value, allowed, label);
}

export function cleanText(value, label, max) {
  return assertText(value, label, max);
}

export function optionalNullable(value, max, label) {
  return nullableText(value, max, label);
}
