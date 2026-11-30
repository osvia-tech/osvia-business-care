import { isStaff, scopeOrgId } from "../../auth.js";
import { todayUtc } from "../../validate.js";
import { mustOrg } from "../organizations.js";
import { requireBillingAccess } from "./common.js";

function billingSummary({ db, actor, url }) {
  requireBillingAccess(actor);
  const requested = url.searchParams.get("organizationId");
  const organizationId = isStaff(actor) && !requested ? null : scopeOrgId(actor, requested || actor.organizationId);
  const org = organizationId ? mustOrg(db, organizationId) : null;
  const args = organizationId ? [organizationId] : [];
  const scoped = (column) => (organizationId ? `${column} = ?` : "1 = 1");
  const today = todayUtc();
  const totals = db.prepare(`
    SELECT
      (SELECT COALESCE(SUM(i.amount - (SELECT COALESCE(SUM(amount_ugx), 0) FROM payments WHERE invoice_id = i.id AND status = 'verified')), 0)
        FROM invoices i WHERE ${scoped("i.organization_id")} AND i.status = 'issued') AS outstanding,
      (SELECT COUNT(*) FROM invoices WHERE ${scoped("organization_id")} AND status = 'issued' AND due_date < ?) AS overdue,
      (SELECT COUNT(*) FROM payments WHERE ${scoped("organization_id")} AND status = 'pending') AS pending
  `).get(...args, ...args, today, ...args);
  const charges = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN status = 'issued' THEN amount_ugx ELSE 0 END), 0) AS outstanding,
      COALESCE(SUM(CASE WHEN status = 'issued' AND due_date < ? THEN amount_ugx ELSE 0 END), 0) AS overdue,
      COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_ugx ELSE 0 END), 0) AS paid,
      COUNT(*) AS count
    FROM property_charges WHERE ${scoped("organization_id")}
  `).get(today, ...args);
  return {
    organizationId,
    organizationName: org?.name || "",
    planId: org?.plan_id ?? null,
    planName: org?.plan_name || "",
    price: org?.price_ugx ?? null,
    subscriptionStatus: org?.subscription_status || "",
    renewalDate: org?.renewal_date || null,
    outstanding: totals.outstanding,
    overdueInvoices: totals.overdue,
    pendingPayments: totals.pending,
    propertyCharges: {
      outstanding: charges.outstanding,
      overdue: charges.overdue,
      paid: charges.paid,
      count: charges.count,
    },
  };
}

export const routes = [
  ["GET", "/api/billing/summary", billingSummary],
];
