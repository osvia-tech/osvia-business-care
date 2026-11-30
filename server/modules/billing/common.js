import { assertOrgAccess, isStaff, requireRole, scopeOrgId } from "../../auth.js";
import { getSetting } from "../../db.js";
import { HttpError } from "../../errors.js";
import { assertBool, assertEnum, assertInt, assertText, fieldPicker, nowIso, todayUtc } from "../../validate.js";

export const money = (amount, currency = "UGX") => `${currency} ${Number(amount).toLocaleString("en-US")}`;

export const INVOICE_STATUSES = ["issued", "paid", "void"];
export const PAYMENT_STATUSES = ["pending", "verified", "rejected"];
export const PLAN_TIERS = ["basic", "standard", "premium", "custom"];

export function requireBillingAccess(actor) {
  if (actor.role !== "admin" && actor.role !== "customer_admin") throw new HttpError(403, "Billing is available to administrators.");
}

export function billingScope(actor, url, alias) {
  requireBillingAccess(actor);
  if (!isStaff(actor)) return { sql: `${alias}.organization_id = ?`, args: [actor.organizationId] };
  const requested = url.searchParams.get("organizationId");
  return requested ? { sql: `${alias}.organization_id = ?`, args: [scopeOrgId(actor, requested)] } : { sql: "1 = 1", args: [] };
}

export function requireInvoiceAdmin(actor) {
  requireRole(actor, "admin");
}

export function subscriptionEvent(db, organizationId, from, to, planId, actorId, note) {
  db.prepare("INSERT INTO subscription_events (organization_id, from_status, to_status, plan_id, actor_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(organizationId, from, to, planId, actorId, note, nowIso());
}

export const INVOICE_SELECT = `
  SELECT i.*, o.name AS organization_name, p.name AS plan_name,
    (SELECT COALESCE(SUM(amount_ugx), 0) FROM payments WHERE invoice_id = i.id AND status = 'verified') AS paid_amount,
    (SELECT COUNT(*) FROM payments WHERE invoice_id = i.id AND status = 'pending') AS pending_payments,
    (SELECT COUNT(*) FROM property_charges WHERE invoice_id = i.id AND status = 'paid') AS paid_charges,
    (SELECT COUNT(*) FROM property_charges WHERE invoice_id = i.id) AS linked_charges
  FROM invoices i JOIN organizations o ON o.id = i.organization_id LEFT JOIN service_plans p ON p.id = i.plan_id
`;

export const PAYMENT_SELECT = `
  SELECT p.*, o.name AS organization_name, i.number AS invoice_number, r.name AS recorder, v.name AS verifier
  FROM payments p JOIN organizations o ON o.id = p.organization_id LEFT JOIN invoices i ON i.id = p.invoice_id
  JOIN users r ON r.id = p.recorded_by LEFT JOIN users v ON v.id = p.confirmed_by
`;

export function mapPlan(row) {
  return {
    id: row.id,
    name: row.name,
    tier: row.tier || "custom",
    price: row.price_ugx,
    currency: row.currency,
    billingPeriodMonths: row.billing_period_months,
    deviceLimit: row.device_limit,
    monitorLimit: row.monitor_limit,
    supportHours: row.support_hours,
    responseTargetHours: row.response_target_hours,
    onsiteVisits: row.onsite_visits,
    remoteSupport: row.remote_support === 1,
    description: row.description,
    active: row.active === 1,
  };
}

export function planFields(body, current = {}) {
  const pick = fieldPicker(body, current);
  return {
    name: pick("name", "name", (v) => assertText(v, "Plan name", 80)),
    tier: pick("tier", "tier", (v) => assertEnum(v, PLAN_TIERS, "Plan tier"), "custom"),
    price_ugx: pick("price", "price_ugx", (v) => assertInt(v, "Price", 1, 1_000_000_000)),
    billing_period_months: pick("billingPeriodMonths", "billing_period_months", (v) => assertInt(v, "Billing period (months)", 1, 24), 1),
    device_limit: pick("deviceLimit", "device_limit", (v) => assertInt(v, "Device limit", 1, 100000)),
    monitor_limit: pick("monitorLimit", "monitor_limit", (v) => assertInt(v, "Monitor limit", 0, 10000), 2),
    support_hours: pick("supportHours", "support_hours", (v) => assertInt(v, "Support hours", 0, 1000)),
    response_target_hours: pick("responseTargetHours", "response_target_hours", (v) => assertInt(v, "Response target (hours)", 1, 720)),
    onsite_visits: pick("onsiteVisits", "onsite_visits", (v) => assertInt(v, "On-site visits", 0, 100), 0),
    remote_support: pick("remoteSupport", "remote_support", assertBool, 1),
    description: pick("description", "description", (v) => assertText(v, "Description", 1000)),
    active: pick("active", "active", assertBool, 1),
  };
}

export function nextInvoiceNumber(db) {
  const prefix = getSetting(db, "invoice_prefix", "INV").replace(/[^A-Z0-9]/gi, "").slice(0, 8) || "INV";
  const year = todayUtc().slice(0, 4);
  const stem = `${prefix}-${year}-`;
  const last = db.prepare("SELECT number FROM invoices WHERE number LIKE ? ORDER BY length(number) DESC, number DESC LIMIT 1").get(`${stem}%`);
  const next = last ? Number(last.number.slice(stem.length)) + 1 : 1;
  return `${stem}${String(next).padStart(4, "0")}`;
}

export function assertBillingOrg(actor, organizationId) {
  assertOrgAccess(actor, organizationId);
  return organizationId;
}
