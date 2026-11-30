import { isStaff, scopeOrgId } from "../../auth.js";
import { audit, getSetting, transaction } from "../../db.js";
import { HttpError } from "../../errors.js";
import { reply, sendFile } from "../../http.js";
import { customerAdminIds, notifyUsers } from "../../notify.js";
import { buildPdf } from "../../pdf.js";
import { addDays, addMonths, assertDate, assertEnum, assertId, assertInt, assertText, nowIso, pageParams, todayUtc } from "../../validate.js";
import { mustOrg } from "../organizations.js";
import { billingScope, INVOICE_SELECT, INVOICE_STATUSES, money, nextInvoiceNumber, requireBillingAccess, requireInvoiceAdmin, subscriptionEvent } from "./common.js";

export function mapInvoice(row) {
  return {
    id: row.id,
    number: row.number,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    planName: row.plan_name || "",
    description: row.description,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    amount: row.amount,
    currency: row.currency,
    status: row.status,
    overdue: row.status === "issued" && row.due_date < todayUtc(),
    paidAmount: row.paid_amount,
    balance: Math.max(0, row.amount - row.paid_amount),
    pendingPayments: row.pending_payments,
    linkedCharges: row.linked_charges,
    issuedAt: row.issued_at,
    dueDate: row.due_date,
    paidAt: row.paid_at,
    voidedAt: row.voided_at,
    voidReason: row.void_reason || "",
  };
}

export function loadInvoice(db, actor, id) {
  requireBillingAccess(actor);
  const row = db.prepare(`${INVOICE_SELECT} WHERE i.id = ?`).get(id);
  if (!row || (!isStaff(actor) && row.organization_id !== actor.organizationId)) throw new HttpError(404, "Not found.");
  return row;
}

function listInvoices({ db, actor, url }) {
  const { page, limit, offset } = pageParams(url);
  const scope = billingScope(actor, url, "i");
  const where = [scope.sql];
  const args = [...scope.args];
  const status = url.searchParams.get("status");
  if (status === "overdue") {
    where.push("i.status = 'issued' AND i.due_date < ?");
    args.push(todayUtc());
  } else if (status) {
    where.push("i.status = ?");
    args.push(assertEnum(status, INVOICE_STATUSES, "status"));
  }
  const clause = where.join(" AND ");
  const total = db.prepare(`SELECT COUNT(*) AS n FROM invoices i WHERE ${clause}`).get(...args).n;
  const items = db.prepare(`${INVOICE_SELECT} WHERE ${clause} ORDER BY i.issued_at DESC, i.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset).map(mapInvoice);
  return { items, page, pageSize: limit, total };
}

function createInvoice({ db, actor, body }) {
  requireInvoiceAdmin(actor);
  const organizationId = scopeOrgId(actor, body.organizationId);
  const org = mustOrg(db, organizationId);
  const planId = body.planId ? assertId(body.planId, "Plan") : org.plan_id;
  const plan = planId ? db.prepare("SELECT * FROM service_plans WHERE id = ?").get(planId) : null;
  if (planId && !plan) throw new HttpError(400, "Choose a valid plan.");
  const periodStart = body.periodStart ? assertDate(body.periodStart, "Period start") : (org.renewal_date && org.renewal_date >= todayUtc() ? org.renewal_date : todayUtc());
  const periodEnd = body.periodEnd ? assertDate(body.periodEnd, "Period end") : addMonths(periodStart, plan?.billing_period_months || 1);
  if (periodEnd <= periodStart) throw new HttpError(400, "The period must end after it starts.");
  const amount = body.amount === undefined || body.amount === "" ? plan?.price_ugx : assertInt(body.amount, "Amount", 1, 1_000_000_000);
  if (!amount) throw new HttpError(400, "Enter an amount or choose a plan.");
  const description = body.description ? assertText(body.description, "Description", 300) : `${plan ? `${plan.name} plan` : "OSVIA services"}, ${periodStart} to ${periodEnd}`;
  const dueDate = body.dueDate ? assertDate(body.dueDate, "Due date") : addDays(todayUtc(), Number(getSetting(db, "invoice_due_days", "14")) || 14);
  const id = transaction(db, () => {
    const number = nextInvoiceNumber(db);
    const info = db.prepare(`
      INSERT INTO invoices (number, organization_id, plan_id, description, period_start, period_end, amount, currency, status, issued_at, due_date, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?, ?)
    `).run(number, organizationId, planId, description, periodStart, periodEnd, amount, plan?.currency || "UGX", nowIso(), dueDate, actor.id);
    const invoiceId = Number(info.lastInsertRowid);
    if (planId && planId !== org.plan_id) {
      db.prepare("UPDATE organizations SET plan_id = ? WHERE id = ?").run(planId, organizationId);
      subscriptionEvent(db, organizationId, org.subscription_status, org.subscription_status, planId, actor.id, `Plan set with invoice ${number}`);
    }
    audit(db, actor.id, "invoice.create", "invoice", invoiceId, organizationId, { number, amount }, actor.ip);
    notifyUsers(db, customerAdminIds(db, organizationId), { title: `Invoice ${number}`, body: `${money(amount, plan?.currency)} due ${dueDate}. ${description}`, kind: "billing", link: "billing" });
    return invoiceId;
  });
  return reply(201, { invoice: mapInvoice(loadInvoice(db, actor, id)) });
}

function invoiceFromCharges({ db, actor, body }) {
  requireInvoiceAdmin(actor);
  const organizationId = scopeOrgId(actor, body.organizationId);
  mustOrg(db, organizationId);
  const ids = Array.isArray(body.chargeIds) ? body.chargeIds.map((value) => assertId(value, "Property charge")) : [];
  if (!ids.length) throw new HttpError(400, "Choose at least one property charge.");
  const placeholders = ids.map(() => "?").join(", ");
  const charges = db.prepare(`SELECT * FROM property_charges WHERE organization_id = ? AND id IN (${placeholders}) AND status = 'issued' AND invoice_id IS NULL`).all(organizationId, ...ids);
  if (charges.length !== ids.length) throw new HttpError(400, "Some charges are already invoiced, paid or not in this organization.");
  const amount = charges.reduce((sum, charge) => sum + charge.amount_ugx, 0);
  if (amount < 1) throw new HttpError(400, "The selected charges have no payable balance.");
  const periodStart = charges.map((charge) => charge.period_start).sort()[0];
  const periodEnd = charges.map((charge) => charge.period_end).sort().at(-1);
  const dueDate = body.dueDate ? assertDate(body.dueDate, "Due date") : addDays(todayUtc(), Number(getSetting(db, "invoice_due_days", "14")) || 14);
  const chargeTypes = [...new Set(charges.map((charge) => charge.charge_type.replaceAll("_", " ")))].sort();
  const description = body.description ? assertText(body.description, "Description", 300) : `${charges.length} property charge(s): ${chargeTypes.join(", ")}`;
  const now = todayUtc();
  const invoiceId = transaction(db, () => {
    const number = nextInvoiceNumber(db);
    const info = db.prepare(`
      INSERT INTO invoices (number, organization_id, plan_id, description, period_start, period_end, amount, currency, status, issued_at, due_date, created_by)
      VALUES (?, ?, NULL, ?, ?, ?, ?, 'UGX', 'issued', ?, ?, ?)
    `).run(number, organizationId, description, periodStart, periodEnd, amount, now, dueDate, actor.id);
    const id = Number(info.lastInsertRowid);
    db.prepare(`UPDATE property_charges SET invoice_id = ?, invoiced_at = ?, updated_at = ? WHERE organization_id = ? AND id IN (${placeholders})`).run(id, new Date().toISOString(), new Date().toISOString(), organizationId, ...ids);
    audit(db, actor.id, "invoice.create", "invoice", id, organizationId, { number, amount, charges: ids }, actor.ip);
    audit(db, actor.id, "property.charge.invoice", "property_charge", ids[0], organizationId, { invoice: number, count: ids.length }, actor.ip);
    notifyUsers(db, customerAdminIds(db, organizationId), { title: `Invoice ${number}`, body: `${money(amount)} for ${charges.length} property charge(s) due ${dueDate}.`, kind: "billing", link: "billing" });
    return id;
  });
  return reply(201, { invoice: mapInvoice(loadInvoice(db, actor, invoiceId)) });
}

function voidInvoice({ db, actor, params, body }) {
  requireInvoiceAdmin(actor);
  const row = loadInvoice(db, actor, params.id);
  if (row.status !== "issued") throw new HttpError(400, "Only an unpaid invoice can be voided.");
  if (row.paid_amount > 0) throw new HttpError(400, "This invoice has verified payments and cannot be voided.");
  if (row.pending_payments > 0) throw new HttpError(400, "Resolve the payments awaiting verification before voiding this invoice.");
  const reason = assertText(body.reason, "Reason", 300);
  transaction(db, () => {
    const now = new Date().toISOString();
    db.prepare("UPDATE invoices SET status = 'void', voided_at = ?, void_reason = ? WHERE id = ?").run(now, reason, row.id);
    db.prepare("UPDATE property_charges SET invoice_id = NULL, invoiced_at = NULL, updated_at = ? WHERE invoice_id = ? AND organization_id = ?").run(now, row.id, row.organization_id);
    audit(db, actor.id, "invoice.void", "invoice", row.id, row.organization_id, { reason, chargesReleased: row.linked_charges }, actor.ip);
  });
  return { invoice: mapInvoice(loadInvoice(db, actor, row.id)) };
}

function invoicePdf({ db, actor, params, res }) {
  const row = loadInvoice(db, actor, params.id);
  const org = mustOrg(db, row.organization_id);
  const payments = db.prepare("SELECT * FROM payments WHERE invoice_id = ? AND status = 'verified' ORDER BY confirmed_at").all(row.id);
  const charges = db.prepare("SELECT charge_type, reference, period_start, period_end, amount_ugx FROM property_charges WHERE invoice_id = ? ORDER BY due_date, id").all(row.id);
  const lines = [
    `Invoice number: ${row.number}`,
    `Issued: ${row.issued_at.slice(0, 10)}    Due: ${row.due_date}`,
    `Status: ${row.status === "issued" ? (row.due_date < todayUtc() ? "OVERDUE" : "UNPAID") : row.status.toUpperCase()}`,
    "",
    { heading: "Bill to" },
    org.name,
    `${org.contact_name} <${org.contact_email}>`,
    org.location || "",
    "",
    { heading: "Details" },
    row.description,
    `Service period: ${row.period_start} to ${row.period_end}`,
    `Amount: ${money(row.amount, row.currency)}`,
    `Verified payments: ${money(row.paid_amount, row.currency)}`,
    `Balance due: ${money(Math.max(0, row.amount - row.paid_amount), row.currency)}`,
    "",
    ...(charges.length ? [{ heading: "Property charges included" }, ...charges.map((charge) => `${charge.reference || charge.charge_type.replaceAll("_", " ")}  ${charge.period_start} to ${charge.period_end}  ${money(charge.amount_ugx)}`), ""] : []),
    ...(payments.length ? [{ heading: "Payments received" }, ...payments.map((payment) => `${payment.confirmed_at.slice(0, 10)}  ${money(payment.amount_ugx, payment.currency)}  ${payment.method.replaceAll("_", " ")}  ref ${payment.reference}`), ""] : []),
    "Pay by bank transfer or mobile money and quote the invoice number as the reference.",
    "OSVIA confirms every payment manually before it is applied.",
  ];
  audit(db, actor.id, "invoice.pdf", "invoice", row.id, row.organization_id, null, actor.ip);
  sendFile(res, { body: buildPdf("Invoice", lines), type: "application/pdf", filename: `${row.number}.pdf` });
}

export const routes = [
  ["GET", "/api/invoices", listInvoices],
  ["POST", "/api/invoices", createInvoice],
  ["POST", "/api/invoices/from-charges", invoiceFromCharges],
  ["GET", "/api/invoices/:id", ({ db, actor, params }) => ({ invoice: mapInvoice(loadInvoice(db, actor, params.id)) })],
  ["POST", "/api/invoices/:id/void", voidInvoice],
  ["GET", "/api/invoices/:id/pdf", invoicePdf],
];
