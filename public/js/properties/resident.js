import {
  api, badge, button, card, clear, empty, errorBox, fmtDate,
  formDialog, h, money, toast, toLocalInput,
} from "../core.js";
import { newPropertyIssueDialog } from "../pages-main.js";
import { RESIDENT_GROUPS, sectionHeader } from "./shared.js";

const VALID_TABS = new Set(["overview", "residence", "documents", "work-orders", "bookings", "visits", "charges", "notices"]);
const TAB_ALIASES = { amenities: "bookings", communication: "notices", "my-residence": "residence" };
const COPY = {
  overview: ["My property", "Everything about your residence, services and property updates in one place."],
  residence: ["My residence", "Your verified occupancy, unit and rooms on file with the property team."],
  documents: ["Property documents", "Shared leases, policies, permits and property records available to residents."],
  "work-orders": ["My work orders", "Facilities work linked to your unit or a report you raised."],
  bookings: ["Bookings & amenities", "Reserve shared facilities and follow your upcoming bookings."],
  visits: ["Visitor passes", "Planned visits and passes issued for your residence."],
  charges: ["Charges & leases", "Your property charges and tenancy records."],
  notices: ["Announcements", "Notices and updates published for your residence."],
};

function header(tab) {
  const [title, description] = COPY[tab] || COPY.overview;
  return sectionHeader(title, description, tab, [
    button("Report a property issue", () => newPropertyIssueDialog(() => location.hash = "#/properties?tab=work-orders"), { kind: "primary", iconName: "plus" }),
  ], RESIDENT_GROUPS);
}

function noticeCard(row, refresh) {
  return card(row.title, [
    h("p", { class: "muted small" }, `${row.priority === "emergency" ? "Emergency notice" : row.priority === "important" ? "Important notice" : "Notice"}${row.publishedAt ? ` · ${fmtDate(row.publishedAt)}` : ""}`),
    h("p", {}, row.body),
  ], { cls: row.priority === "emergency" ? "bad" : "", actions: button("Mark as read", async () => {
    await api("POST", `/api/property/communications/announcements/receipt?reference=${encodeURIComponent(row.reference)}`, {});
    toast("Notice marked as read.");
    await refresh();
  }, { kind: "small ghost" }) });
}

function simpleCard(title, text, meta = "") {
  return card(title, [meta ? h("p", { class: "muted small" }, meta) : null, h("p", {}, text)]);
}

function statusLine(label, details, status) {
  return h("p", {}, h("strong", {}, label), ` · ${details} · `, badge(status));
}

async function workOrderCard(row) {
  return card(row.title, [
    h("p", { class: "muted small" }, [row.reference, row.location, row.assetName].filter(Boolean).join(" · ")),
    h("p", {}, row.status.replaceAll("_", " "), row.priority !== "normal" ? ` · ${row.priority} priority` : "", row.dueDate ? ` · due ${fmtDate(row.dueDate)}` : ""),
    row.ticketNumber ? h("a", { class: "small", href: "#/tickets" }, `Related ticket ${row.ticketNumber}`) : null,
  ], { cls: row.overdue ? "bad" : "" });
}

async function workOrders(refresh) {
  const data = await api("GET", "/api/property/resident/work-orders");
  return data.items.length ? h("div", { class: "stack" }, await Promise.all(data.items.map(workOrderCard))) : empty("No work orders", "When a report becomes a facilities work order, it appears here.");
}

function requestBooking(data, refresh) {
  if (!data.amenities.length) throw new Error("No bookable amenities are registered at your property yet.");
  formDialog("Request an amenity booking", [
    { name: "amenityReference", label: "Amenity", type: "select", required: true, options: data.amenities.map((item) => [item.reference, `${item.name} · capacity ${item.capacity}${item.feeUgx ? ` · UGX ${item.feeUgx.toLocaleString("en-UG")}` : ""}`]) },
    { name: "title", label: "Purpose", required: true, max: 160, placeholder: "e.g. Family gathering" },
    { name: "startsAt", label: "Starts at", type: "datetime-local", required: true, value: toLocalInput(new Date(Date.now() + 86400000).toISOString()) },
    { name: "endsAt", label: "Ends at", type: "datetime-local", required: true, value: toLocalInput(new Date(Date.now() + 90000000).toISOString()) },
    { name: "notes", label: "Notes for the property team", type: "textarea", max: 1000, full: true },
  ], async (values, close) => {
    const result = await api("POST", "/api/property/amenities/requests", {
      ...values,
      startsAt: new Date(values.startsAt).toISOString(),
      endsAt: new Date(values.endsAt).toISOString(),
    });
    close();
    toast(`${result.reference} sent for confirmation.`);
    await refresh();
  }, { wide: true, intro: "Requests are checked against existing bookings before the property team confirms them." });
}

function requestPass(data, refresh) {
  formDialog("Request a visitor pass", [
    { name: "visitorName", label: "Visitor name", required: true, max: 120 },
    { name: "visitorPhone", label: "Visitor phone", max: 40 },
    { name: "vehiclePlate", label: "Vehicle plate", max: 40 },
    { name: "purpose", label: "Purpose of visit", type: "textarea", max: 300, full: true },
    { name: "validFrom", label: "Valid from", type: "datetime-local", required: true, value: toLocalInput(new Date().toISOString()) },
    { name: "validUntil", label: "Valid until", type: "datetime-local", required: true, value: toLocalInput(new Date(Date.now() + 4 * 3600000).toISOString()) },
    { name: "expectedAt", label: "Expected arrival", type: "datetime-local" },
  ], async (values, close) => {
    const result = await api("POST", "/api/property/gate/requests", {
      ...values,
      validFrom: new Date(values.validFrom).toISOString(),
      validUntil: new Date(values.validUntil).toISOString(),
      expectedAt: values.expectedAt ? new Date(values.expectedAt).toISOString() : null,
    });
    close();
    toast(result.status === "refused" ? "This request was refused after a watchlist check." : `Pass ${result.passCode} recorded as ${result.status}.`);
    await refresh();
  }, { wide: true, intro: "The pass is tied to your verified residence. Gate staff review the request before entry." });
}

async function content(tab, data, refresh) {
  if (tab === "residence") {
    return [
      card("Your occupancy", [
        h("p", {}, h("strong", {}, data.residentName), h("span", { class: "muted" }, ` · ${data.propertyName} · Unit ${data.unitNumber}`)),
        h("p", { class: "muted small" }, "Contact the property team if this information is incorrect; residency is verified by your account email."),
      ]),
    ];
  }
  if (tab === "notices") {
    return data.announcements.length ? h("div", { class: "stack" }, data.announcements.map((row) => noticeCard(row, refresh))) : empty("No current announcements", "Important property notices will appear here.");
  }
  if (tab === "charges") {
    return [
      card("Charges", data.charges.length ? data.charges.map((row) => statusLine(row.reference, `${row.type} · ${money(row.amountUgx)} · due ${row.dueDate}`, row.status)) : [empty("No charges recorded")]),
      card("Leases", data.leases.length ? data.leases.map((row) => statusLine(row.leaseNumber, `${fmtDate(row.startDate)} → ${row.endDate ? fmtDate(row.endDate) : "open-ended"}`, row.status)) : [empty("No leases recorded")]),
    ];
  }
  if (tab === "documents") {
    return card("Shared documents", data.documents.length ? data.documents.map((row) => h("p", {}, h("strong", {}, row.title), ` · ${row.category}${row.expiresAt ? ` · expires ${fmtDate(row.expiresAt)}` : ""}`)) : [empty("No shared documents")]);
  }
  if (tab === "bookings") {
    return [
      card("Amenities at your property", data.amenities.length ? data.amenities.map((item) => simpleCard(item.name, item.rules || "No additional rules recorded.", [`Capacity ${item.capacity}`, item.feeUgx ? money(item.feeUgx) : "No fee", item.openingHours].filter(Boolean).join(" · "))) : [empty("No amenities registered")], { actions: button("Request a booking", () => requestBooking(data, refresh), { kind: "primary small", iconName: "plus" }) }),
      card("Upcoming bookings", data.bookings.length ? data.bookings.map((row) => statusLine(row.title, `${row.amenity} · ${fmtDate(row.startsAt)}`, row.status)) : [empty("No upcoming bookings")]),
    ];
  }
  if (tab === "visits") {
    return [
      card("Active visitor passes", data.passes.length ? data.passes.map((row) => statusLine(row.visitorName, `${row.passCode} · ${fmtDate(row.validFrom)} → ${fmtDate(row.validUntil)}`, row.status)) : [empty("No active visitor passes")], { actions: button("Request a pass", () => requestPass(data, refresh), { kind: "primary small", iconName: "plus" }) }),
      card("How gate requests work", [h("p", {}, "Requests are linked to your verified unit and reviewed by OSVIA and property staff. Pass codes are shown here once a pass is issued.")]),
    ];
  }
  if (tab === "work-orders") return workOrders(refresh);
  const [orders, notices] = await Promise.all([workOrders(refresh), Promise.resolve(data.announcements)]);
  return [
    h("div", { class: "stats" }, ...[
      h("div", { class: "stat" }, h("span", { class: "stat-label" }, "Property"), h("span", { class: "stat-value" }, data.propertyName), h("span", { class: "stat-hint" }, `Unit ${data.unitNumber}`)),
      h("div", { class: "stat" }, h("span", { class: "stat-label" }, "Unread notices"), h("span", { class: "stat-value" }, String(notices.length)), h("span", { class: "stat-hint" }, "Current announcements")),
      h("div", { class: "stat" }, h("span", { class: "stat-label" }, "Upcoming bookings"), h("span", { class: "stat-value" }, String(data.bookings.length)), h("span", { class: "stat-hint" }, "Confirmed or requested")),
      h("div", { class: "stat" }, h("span", { class: "stat-label" }, "Charges"), h("span", { class: "stat-value" }, String(data.charges.length)), h("span", { class: "stat-hint" }, "Issued to your residence")),
    ]),
    card("Latest updates", notices.length ? notices.slice(0, 3).map((row) => noticeCard(row, refresh)) : [empty("No current announcements")]),
    card("Your work orders", [orders]),
  ];
}

export async function residentWorkspace(main, query) {
  const requested = TAB_ALIASES[query.get("tab")] || query.get("tab");
  const tab = VALID_TABS.has(requested) ? requested : "overview";
  const refresh = () => residentWorkspace(main, query);
  clear(main, ...header(tab), h("div", { class: "loading" }, "Loading your property services…"));
  try {
    const data = await api("GET", "/api/property/communications/dashboard");
    clear(main, ...header(tab), ...await content(tab, data, refresh));
  } catch (error) {
    clear(main, ...header(tab), errorBox(error, refresh));
  }
}
