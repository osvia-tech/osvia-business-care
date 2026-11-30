import { transaction } from "../../db.js";
import { customerAdminIds, notifyUsers, staffIds } from "../../notify.js";
import { addDays, todayUtc } from "../../validate.js";
import { subscriptionEvent } from "./common.js";

export function billingJobs(db, now = new Date()) {
  const today = todayUtc(now);
  let changed = 0;
  for (const org of db.prepare("SELECT id, name, renewal_date FROM organizations WHERE subscription_status = 'active' AND renewal_date IS NOT NULL AND renewal_date <= ?").all(addDays(today, 7))) {
    const lapsed = org.renewal_date < today;
    transaction(db, () => {
      if (lapsed) {
        db.prepare("UPDATE organizations SET subscription_status = 'past_due' WHERE id = ? AND subscription_status = 'active'").run(org.id);
        subscriptionEvent(db, org.id, "active", "past_due", null, null, `Renewal date ${org.renewal_date} passed without a verified payment`);
        changed += 1;
      }
      notifyUsers(db, customerAdminIds(db, org.id), {
        title: lapsed ? "Subscription renewal overdue" : "Subscription renews soon",
        body: lapsed ? `Your plan renewal was due ${org.renewal_date}. Pay the renewal invoice to keep full service.` : `Your plan renews on ${org.renewal_date}.`,
        kind: "billing",
        link: "billing",
        marker: `renewal:${org.id}:${org.renewal_date}:${lapsed ? "lapsed" : "soon"}`,
      });
      if (lapsed) notifyUsers(db, staffIds(db, ["admin"]), { title: `${org.name} is past due`, body: `Renewal date ${org.renewal_date}.`, kind: "billing", link: `organizations/${org.id}`, marker: `renewal-staff:${org.id}:${org.renewal_date}` });
    });
  }
  for (const invoice of db.prepare("SELECT * FROM invoices WHERE status = 'issued' AND due_date < ?").all(today)) {
    notifyUsers(db, customerAdminIds(db, invoice.organization_id), { title: `Invoice ${invoice.number} is overdue`, body: `It was due ${invoice.due_date}.`, kind: "billing", link: "billing", marker: `invoice-overdue:${invoice.id}` });
  }
  for (const charge of db.prepare("SELECT c.id, c.organization_id, c.reference, c.amount_ugx, c.due_date, p.name AS property_name FROM property_charges c JOIN properties p ON p.id = c.property_id WHERE c.status = 'issued' AND c.invoice_id IS NULL AND c.due_date < ?").all(today)) {
    notifyUsers(db, customerAdminIds(db, charge.organization_id), {
      title: `Property charge overdue at ${charge.property_name}`,
      body: `${charge.reference || "Charge"} of UGX ${Number(charge.amount_ugx).toLocaleString("en-US")} was due ${charge.due_date}.`,
      kind: "billing",
      link: "billing?tab=charges",
      marker: `property-charge-overdue:${charge.id}:${charge.due_date}`,
    });
  }
  return changed;
}
