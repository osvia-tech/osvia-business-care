import { api, badge, card, clear, empty, errorBox, fmtDate, h, orgOptions } from "../core.js";
import { sectionHeader } from "./shared.js";

const METRICS = [
  ["Properties", "properties", "Registered sites"],
  ["Buildings", "buildings", "Active structures"],
  ["Units", "units", "Active leasable units"],
  ["Rooms", "rooms", "Active rooms"],
  ["Facility assets", "facilityAssets", "Registered systems"],
  ["Active residents", "activeResidents", "Verified occupants"],
  ["Active leases", "activeLeases", "Current tenancies"],
  ["Open work orders", "openWorkOrders", "Tracked facilities work"],
];

const ATTENTION = [
  ["Overdue work orders", "workOrders", (row) => `${row.reference} · ${row.title}${row.location ? ` · ${row.location}` : ""}`, (row) => `${row.dueDate ? `Due ${fmtDate(row.dueDate)}` : "No due date"} · ${row.status}`],
  ["Inspections due soon", "inspections", (row) => row.title, (row) => `${row.propertyName || "Property not set"} · ${row.status} · ${row.dueDate ? fmtDate(row.dueDate) : "No date"}`],
  ["Open compliance findings", "findings", (row) => row.title, (row) => `${row.severity} severity${row.propertyName ? ` · ${row.propertyName}` : ""}${row.dueDate ? ` · due ${fmtDate(row.dueDate)}` : ""}`],
  ["Documents expiring", "documents", (row) => row.title, (row) => `${row.propertyName || "Property not set"} · expires ${fmtDate(row.expiresAt)}`],
  ["Overdue charges", "charges", (row) => row.reference, (row) => `${row.propertyName || "Property not set"} · UGX ${Number(row.amountUgx || 0).toLocaleString("en-UG")} · due ${row.dueDate}`],
];

function attentionCard(title, key, items, titleFor, metaFor) {
  return card(title, items.length ? h("ul", { class: "mini-list" }, items.map((row) => h("li", { class: "col" },
    h("strong", {}, titleFor(row)), h("small", { class: "muted" }, metaFor(row))))) : [empty(`No ${key.replace(/([A-Z])/g, " $1").toLowerCase()}`, "Nothing needs attention here.")]);
}

export async function overviewPage(main, query) {
  const header = () => sectionHeader("Property overview", "A production view of the portfolio, occupancy, facilities work and compliance deadlines.", "overview");
  clear(main, ...header(), h("div", { class: "loading" }, "Loading property overview…"));
  try {
    const orgs = await orgOptions(true);
    const selected = query.get("organizationId") || "";
    const picker = h("label", { class: "muted small" }, "Organization ",
      h("select", { onchange: (event) => { location.hash = `#/properties?tab=overview&organizationId=${event.target.value}`; } },
        orgs.map(([value, text]) => h("option", { value, selected: value === selected }, text))));
    const suffix = selected ? `&organizationId=${encodeURIComponent(selected)}` : "";
    const data = await api("GET", `/api/properties/summary?${suffix}`);
    const stats = h("div", { class: "stats" }, METRICS.map(([text, key, hint]) => h("div", { class: "stat" },
      h("span", { class: "stat-label" }, text), h("span", { class: "stat-value" }, String(data.counts[key] ?? 0)), h("span", { class: "stat-hint" }, hint))));
    clear(main, ...header(), h("div", { class: "row-actions property-toolbar" }, picker),
      card("Portfolio at a glance", [stats]),
      h("div", { class: "grid-2" }, ...ATTENTION.slice(0, 4).map(([title, key, titleFor, metaFor]) => attentionCard(title, key, data.attention[key] || [], titleFor, metaFor))),
      ...ATTENTION.slice(4).map(([title, key, titleFor, metaFor]) => attentionCard(title, key, data.attention[key] || [], titleFor, metaFor)),
      h("p", { class: "muted small" }, `Snapshot taken ${fmtDate(data.asOf)}. Counts come from recorded property operations only.`));
  } catch (error) {
    clear(main, ...header(), errorBox(error, () => overviewPage(main, query)));
  }
}
