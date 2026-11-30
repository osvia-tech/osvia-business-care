import { isStaff, requireOperationalOrg, scopeOrgId } from "../../auth.js";
import { PAYMENT_METHODS } from "../../constants.js";
import { audit, transaction } from "../../db.js";
import { HttpError } from "../../errors.js";
import { reply, sendFile } from "../../http.js";
import { customerAdminIds, notifyUsers, staffIds } from "../../notify.js";
import { buildPdf } from "../../pdf.js";
import { assertEnum, assertId, assertInt, assertText, nullableText, nowIso, pageParams } from "../../validate.js";
import { mustOrg } from "../organizations.js";
import { billingScope, INVOICE_SELECT, money, PAYMENT_SELECT, requireBillingAccess, requireInvoiceAdmin, subscriptionEvent } from "./common.js";

export function mapPayment(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice_number || "",
    amount: row.amount_ugx,
    currency: row.currency,
    method: row.method,
    reference: row.reference,
    note: row.note || "",
    status: row.status,
    recordedBy: row.recorder,
    verifiedBy: row.verifier || "",
    verifiedAt: row.confirmed_at,
    reconciliationNote: row.reconciliation_note || "",
    rejectedReason: row.rejected_reason || "",
    createdAt: row.created_at,
  };
}

function listPayments({ db, actor, url }) {
  const { page, limit, offset } = pageParams(url);
  const scope = billingScope(actor, url, "p");
  const where = [scope.sql];
  const args = [...scope.args];
  const status = url.searchParams.get("status");
  if (status) {
    where.push("p.status = ?");
    args.push(assertEnum(status, ["pending", "verified", "rejected"], "status"));
  }
  const clause = where.join(" AND ");
  const total = db.prepare(`SELECT COUNT(*) AS n FROM payments p WHERE ${clause}`).get(...args).n;
  const items = db.prepare(`${PAYMENT_SELECT} WHERE ${clause} ORDER BY p.status = 'pending' DESC, p.created_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset).map(mapPayment);
  return { items, page, pageSize: limit, total };
}

function recordPayment({ db, actor, body }) {
  requireBillingAccess(actor);
  requireOperationalOrg(db, actor);
  const organizationId = scopeOrgId(actor, body.organizationId);
  mustOrg(db, organizationId);
  let invoiceId = null;
  if (body.invoiceId) {
    invoiceId = assertId(body.invoiceId, "Invoice");
    const invoice = db.prepare(`${INVOICE_SELECT} WHERE i.id = ? AND i.organization_id = ?`).get(invoiceId, organizationId);
    if (!invoice) throw new HttpError(400, "That invoice belongs to another organization.");
    if (invoice.status !== "issued") throw new HttpError(400, "That invoice is not awaiting payment.");
  }
  const amount = assertInt(body.amount, "Amount", 1, 1_000_000_000);
  if (invoiceId) {
    const invoice = db.prepare(`${INVOICE_SELECT} WHERE i.id = ?`).get(invoiceId);
    const balance = Math.max(0, invoice.amount - invoice.paid_amount);
    if (amount > balance) throw new HttpError(400, `Enter ${money(balance)} or less for this invoice. Partial payments are accepted.`);
  }
  const method = assertEnum(body.method, PAYMENT_METHODS, "payment method");
  const reference = assertText(body.reference, "Transaction reference", 120);
  if (db.prepare("SELECT 1 FROM payments WHERE organization_id = ? AND method = ? AND reference = ? AND status != 'rejected'").get(organizationId, method, reference)) {
    throw new HttpError(409, "A payment with this reference is already recorded.");
  }
  const id = transaction(db, () => {
    const info = db.prepare(`
      INSERT INTO payments (organization_id, invoice_id, amount_ugx, currency, method, reference, note, status, recorded_by, created_at)
      VALUES (?, ?, ?, 'UGX', ?, ?, ?, 'pending', ?, ?)
    `).run(organizationId, invoiceId, amount, method, reference, nullableText(body.note, 500, "Note"), actor.id, nowIso());
    const paymentId = Number(info.lastInsertRowid);
    audit(db, actor.id, "payment.record", "payment", paymentId, organizationId, { amount, method, invoiceId }, actor.ip);
    notifyUsers(db, staffIds(db, ["admin"]), { title: "Payment awaiting verification", body: `${money(amount)} by ${method.replaceAll("_", " ")}, reference ${reference}.`, kind: "billing", link: "billing" });
    return paymentId;
  });
  return reply(201, { payment: mapPayment(db.prepare(`${PAYMENT_SELECT} WHERE p.id = ?`).get(id)), message: "Recorded as pending. OSVIA will verify it against its payment records." });
}

function verifyPayment({ db, actor, params, body }) {
  requireInvoiceAdmin(actor);
  const row = db.prepare("SELECT * FROM payments WHERE id = ?").get(params.id);
  if (!row) throw new HttpError(404, "Not found.");
  if (row.status !== "pending") throw new HttpError(400, "Only a pending payment can be verified.");
  if (body.confirmReceived !== true) throw new HttpError(400, "Confirm that the money appears in the OSVIA bank or mobile-money statement.");
  const note = assertText(body.reconciliationNote, "Reconciliation note", 500);
  const now = nowIso();
  transaction(db, () => {
    db.prepare("UPDATE payments SET status = 'verified', confirmed_by = ?, confirmed_at = ?, reconciliation_note = ? WHERE id = ? AND status = 'pending'").run(actor.id, now, note, row.id);
    audit(db, actor.id, "payment.verify", "payment", row.id, row.organization_id, { amount: row.amount_ugx, reason: note, changes: { status: ["pending", "verified"] } }, actor.ip);
    if (row.invoice_id) {
      const invoice = db.prepare(`${INVOICE_SELECT} WHERE i.id = ?`).get(row.invoice_id);
      const otherVerified = db.prepare("SELECT COALESCE(SUM(amount_ugx), 0) AS n FROM payments WHERE invoice_id = ? AND status = 'verified' AND id != ?").get(row.invoice_id, row.id).n;
      if (otherVerified + row.amount_ugx > invoice.amount) {
        throw new HttpError(400, "This payment would put the invoice above its total. Reject it and ask for the correct amount.");
      }
      if (invoice.status === "issued" && invoice.paid_amount >= invoice.amount) {
        db.prepare("UPDATE invoices SET status = 'paid', paid_at = ? WHERE id = ?").run(now, invoice.id);
        const paidCharges = db.prepare("UPDATE property_charges SET status = 'paid', updated_at = ? WHERE invoice_id = ? AND organization_id = ? AND status = 'issued'").run(now, invoice.id, invoice.organization_id).changes;
        let renewal = null;
        if (invoice.plan_id) {
          const org = mustOrg(db, invoice.organization_id);
          renewal = !org.renewal_date || invoice.period_end > org.renewal_date ? invoice.period_end : org.renewal_date;
          db.prepare("UPDATE organizations SET subscription_status = 'active', plan_id = ?, renewal_date = ? WHERE id = ?").run(invoice.plan_id, renewal, org.id);
          subscriptionEvent(db, org.id, org.subscription_status, "active", invoice.plan_id, actor.id, `Invoice ${invoice.number} paid`);
        }
        audit(db, actor.id, "invoice.paid", "invoice", invoice.id, invoice.organization_id, { chargesPaid: paidCharges, renewal }, actor.ip);
      }
    }
    notifyUsers(db, customerAdminIds(db, row.organization_id), { title: "Payment verified", body: `OSVIA verified your payment of ${money(row.amount_ugx, row.currency)} (reference ${row.reference}).`, kind: "billing", link: "billing" });
  });
  return { payment: mapPayment(db.prepare(`${PAYMENT_SELECT} WHERE p.id = ?`).get(row.id)) };
}

function rejectPayment({ db, actor, params, body }) {
  requireInvoiceAdmin(actor);
  const row = db.prepare("SELECT * FROM payments WHERE id = ?").get(params.id);
  if (!row) throw new HttpError(404, "Not found.");
  if (row.status !== "pending") throw new HttpError(400, "Only a pending payment can be rejected.");
  const reason = assertText(body.reason, "Reason", 300);
  transaction(db, () => {
    db.prepare("UPDATE payments SET status = 'rejected', rejected_reason = ?, confirmed_by = ?, confirmed_at = ? WHERE id = ?").run(reason, actor.id, nowIso(), row.id);
    audit(db, actor.id, "payment.reject", "payment", row.id, row.organization_id, { reason }, actor.ip);
    notifyUsers(db, customerAdminIds(db, row.organization_id), { title: "Payment could not be verified", body: `Reference ${row.reference}: ${reason}`, kind: "billing", link: "billing" });
  });
  return { payment: mapPayment(db.prepare(`${PAYMENT_SELECT} WHERE p.id = ?`).get(row.id)) };
}

function receiptPdf({ db, actor, params, res }) {
  requireBillingAccess(actor);
  const row = db.prepare(`${PAYMENT_SELECT} WHERE p.id = ?`).get(params.id);
  if (!row || (!isStaff(actor) && row.organization_id !== actor.organizationId)) throw new HttpError(404, "Not found.");
  if (row.status !== "verified") throw new HttpError(400, "A receipt is available only after OSVIA verifies the payment.");
  const lines = [
    `Receipt number: RCT-${String(row.id).padStart(6, "0")}`,
    `Date verified: ${row.confirmed_at.slice(0, 10)}`,
    "",
    { heading: "Received from" },
    row.organization_name,
    "",
    { heading: "Payment" },
    `Amount: ${money(row.amount_ugx, row.currency)}`,
    `Method: ${row.method.replaceAll("_", " ")}`,
    `Reference: ${row.reference}`,
    row.invoice_number ? `Applied to invoice: ${row.invoice_number}` : "Not linked to an invoice",
    `Verified by: ${row.verifier}`,
  ];
  audit(db, actor.id, "payment.receipt", "payment", row.id, row.organization_id, null, actor.ip);
  sendFile(res, { body: buildPdf("Payment receipt", lines), type: "application/pdf", filename: `receipt-${row.id}.pdf` });
}

export const routes = [
  ["GET", "/api/payments", listPayments],
  ["POST", "/api/payments", recordPayment],
  ["POST", "/api/payments/:id/verify", verifyPayment],
  ["POST", "/api/payments/:id/reject", rejectPayment],
  ["GET", "/api/payments/:id/receipt", receiptPdf],
];
