import { api, clear, errorBox, h, isRole } from "../core.js";
import { chargesSection } from "./charges.js";
import { invoicesSection } from "./invoices.js";
import { overviewSection } from "./overview.js";
import { paymentsSection } from "./payments.js";
import { plansSection } from "./plans.js";
import { CUSTOMER_TABS, sectionHeader, STAFF_TABS } from "./shared.js";

const DESCRIPTION = "Invoices, manual payment verification, property charges and service plans. All amounts are in Uganda shillings.";

export async function billingPage(main, query) {
  const staff = isRole("admin");
  const items = staff ? STAFF_TABS : CUSTOMER_TABS;
  const requested = query.get("tab");
  const tab = items.some(([key]) => key === requested) ? requested : staff ? "payments" : "overview";
  const header = (actions = []) => sectionHeader("Billing & payments", DESCRIPTION, tab, actions, items);

  clear(main, ...header(), h("div", { class: "loading" }, "Loading billing…"));
  try {
    const summary = await api("GET", "/api/billing/summary");
    let section;
    if (tab === "overview") section = overviewSection(summary);
    else if (tab === "invoices") section = invoicesSection({ orgScoped: !staff, staff });
    else if (tab === "payments") section = paymentsSection({ orgScoped: !staff, staff });
    else if (tab === "charges") section = chargesSection({ staff });
    else section = await plansSection({ staff, summary });
    clear(main, ...header(section.actions), section.el);
  } catch (error) {
    clear(main, ...header(), errorBox(error, () => billingPage(main, query)));
  }
}

export { subscriptionCard } from "./plans.js";
