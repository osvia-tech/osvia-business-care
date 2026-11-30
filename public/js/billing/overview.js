import { badge, card, fmtDate, h, label, money, stat } from "../core.js";
import { moneyText } from "./shared.js";

export function overviewSection(summary) {
  const charges = summary.propertyCharges || { outstanding: 0, overdue: 0, paid: 0, count: 0 };
  const stats = h("div", { class: "stats" },
    stat("Plan", summary.planName || "None", { hint: summary.price ? money(summary.price) : "" }),
    stat("Subscription", label(summary.subscriptionStatus || "unpaid"), {
      tone: summary.subscriptionStatus === "active" ? "ok" : summary.subscriptionStatus === "past_due" ? "bad" : "warn",
      hint: summary.renewalDate ? `Renews ${fmtDate(summary.renewalDate)}` : "",
    }),
    stat("Invoice balance", moneyText(summary.outstanding), { tone: summary.overdueInvoices ? "bad" : "" }),
    stat("Payments being verified", summary.pendingPayments, { tone: summary.pendingPayments ? "warn" : "" }),
    stat("Property charges due", moneyText(charges.outstanding), { tone: charges.overdue ? "bad" : "" }),
    stat("Property charges paid", moneyText(charges.paid)));

  return {
    el: h("div", { class: "stack" },
      stats,
      card("Your billing at a glance", [
        h("p", {}, summary.subscriptionStatus === "active" ? h("span", {}, badge("active"), " Your service plan is active.") : h("span", {}, badge(summary.subscriptionStatus || "unpaid"), " OSVIA activates the plan after a payment is verified.")),
        h("p", { class: "muted" }, "Invoices cover your IT service plan. Property charges cover rent, levies and utilities recorded for your unit. Report a payment with its proof or reference; OSVIA confirms every payment manually."),
        h("p", { class: "muted small" }, charges.count ? `${charges.count} property charge record(s) on file.` : "No property charge records on file."),
      ])),
    actions: [],
  };
}
