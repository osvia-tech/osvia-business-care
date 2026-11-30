import { api, badge, card, clear, empty, fmtDate, h, isStaff } from "../core.js";
import {
  ANNOUNCEMENT_PRIORITIES, AUDIENCES, localDateTime, orgFilterConfig,
  resourceSection, sectionHeader, treeOptions,
} from "./shared.js";

const RESIDENT_TITLE = "Communication";
const RESIDENT_DESCRIPTION = "Notices, community updates and your residence information.";
const RESIDENT_TABS = [["communication", "Communication"]];

function noticeCard(row) {
  return card(row.title, [
    h("p", { class: "muted small" }, `${row.priority === "emergency" ? "Emergency notice" : row.priority === "important" ? "Important notice" : "Notice"} · ${row.propertyName || "All properties"}${row.publishedAt ? ` · ${fmtDate(row.publishedAt)}` : ""}`),
    h("p", {}, row.body),
  ], { cls: row.priority === "emergency" ? "bad" : "" });
}

async function residentView(main) {
  clear(main, ...sectionHeader(RESIDENT_TITLE, RESIDENT_DESCRIPTION, "communication", [], RESIDENT_TABS), h("div", { class: "loading" }, "Loading your property updates…"));
  try {
    const data = await api("GET", "/api/property/communications/dashboard");
    clear(main, ...sectionHeader(RESIDENT_TITLE, RESIDENT_DESCRIPTION, "communication", [], RESIDENT_TABS),
      card("Your residence", [
        h("p", {}, h("strong", {}, data.residentName), h("span", { class: "muted" }, ` · ${data.propertyName} · Unit ${data.unitNumber}`)),
      ]),
      card("Announcements", data.announcements.length ? data.announcements.map(noticeCard) : [empty("No current announcements", "Important property notices will appear here.")]),
      card("Active visitor passes", data.passes.length ? data.passes.map((pass) => h("p", {}, h("strong", {}, pass.visitorName), ` · ${pass.passCode} · ${fmtDate(pass.validFrom)} → ${fmtDate(pass.validUntil)} · ${pass.status}`)) : [empty("No visitor passes", "Planned visits will appear here.")]),
      card("Upcoming bookings", data.bookings.length ? data.bookings.map((booking) => h("p", {}, h("strong", {}, booking.title), ` · ${booking.amenity} · ${fmtDate(booking.startsAt)} · ${booking.status}`)) : [empty("No upcoming bookings")]),
      card("Charges", data.charges.length ? data.charges.map((charge) => h("p", {}, h("strong", {}, charge.reference), ` · ${charge.type} · UGX ${charge.amountUgx.toLocaleString("en-UG")} · due ${charge.dueDate} · ${charge.status}`)) : [empty("No charges recorded")]),
      card("Leases", data.leases.length ? data.leases.map((lease) => h("p", {}, h("strong", {}, lease.leaseNumber), ` · ${fmtDate(lease.startDate)} → ${lease.endDate ? fmtDate(lease.endDate) : "open-ended"} · ${lease.status}`)) : [empty("No leases recorded")]),
      card("Documents", data.documents.length ? data.documents.map((doc) => h("p", {}, h("strong", {}, doc.title), ` · ${doc.category}${doc.expiresAt ? ` · expires ${fmtDate(doc.expiresAt)}` : ""}`)) : [empty("No shared documents")]));
  } catch (error) {
    clear(main, ...sectionHeader(RESIDENT_TITLE, RESIDENT_DESCRIPTION, "communication", [], RESIDENT_TABS), h("div", { class: "banner bad" }, error.message));
  }
}

export async function communicationSection(main, query) {
  if (!isStaff()) return residentView(main);
  clear(main, ...sectionHeader("Communication", "Property announcements, audience targeting, read receipts and resident notices.", "communication"), h("div", { class: "loading" }, "Loading announcements…"));
  try {
    const properties = await treeOptions("properties");
    const units = await treeOptions("units");
    const announcements = resourceSection({
      title: "Announcements", singular: "announcement", endpoint: "/api/property/communications/announcements",
      columns: [
        { label: "Title", sort: "title", key: "title" },
        { label: "Audience", sort: "access", render: (row) => badge(row.audience) },
        { label: "Property", key: "propertyName" },
        { label: "Priority", sort: "priority", render: (row) => badge(row.priority) },
        { label: "Published", sort: "published", render: (row) => fmtDate(row.publishAt) },
        { label: "Pinned", render: (row) => row.pinned ? "Yes" : "—" },
      ],
      filters: [await orgFilterConfig(), { name: "propertyId", label: "Property", value: query.get("propertyId") || "", options: [["", "All properties"], ...properties] }],
      defaultSort: { key: "published", dir: "desc" },
      fields: (row) => [
        { name: "propertyId", label: "Property", type: "select", required: true, options: [["", "Choose property"], ...properties], value: row?.propertyId || "" },
        { name: "unitId", label: "Specific unit (optional)", type: "select", options: [["", "All units"], ...units], value: row?.unitId || "" },
        { name: "title", label: "Title", required: true, max: 200 },
        { name: "body", label: "Message", type: "textarea", required: true, max: 8000, full: true },
        { name: "audience", label: "Audience", type: "select", options: AUDIENCES.map((value) => [value, value]) },
        { name: "priority", label: "Priority", type: "select", options: ANNOUNCEMENT_PRIORITIES.map((value) => [value, value]) },
        { name: "pinned", label: "Pin to top", type: "checkbox" },
        { name: "publishAt", label: "Publish at", type: "datetime-local", required: true, value: row?.publishAt ? localDateTime(row.publishAt) : localDateTime(new Date().toISOString()) },
        { name: "expiresAt", label: "Expires at", type: "datetime-local", value: localDateTime(row?.expiresAt) },
      ],
      wide: true,
    });
    clear(main, ...sectionHeader("Communication", "Property announcements, audience targeting, read receipts and resident notices.", "communication"), announcements.el);
  } catch (error) {
    clear(main, ...sectionHeader("Communication", "Property announcements, audience targeting, read receipts and resident notices.", "communication"), h("div", { class: "banner bad" }, error.message));
  }
}
