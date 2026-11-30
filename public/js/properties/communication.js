import { clear, h } from "../core.js";
import {
  ANNOUNCEMENT_PRIORITIES, AUDIENCES, localDateTime, orgFilterConfig,
  resourceSection, sectionHeader, treeOptions,
} from "./shared.js";

export async function communicationSection(main, query) {
  clear(main, ...sectionHeader("Communication", "Property announcements, audience targeting, read receipts and resident notices.", "communication"), h("div", { class: "loading" }, "Loading announcements…"));
  try {
    const properties = await treeOptions("properties");
    const units = await treeOptions("units");
    const announcements = resourceSection({
      title: "Announcements", singular: "announcement", endpoint: "/api/property/communications/announcements",
      columns: [
        { label: "Title", sort: "title", key: "title" },
        { label: "Audience", sort: "access", render: (row) => row.audience },
        { label: "Property", key: "propertyName" },
        { label: "Priority", sort: "priority", render: (row) => row.priority },
        { label: "Published", sort: "published", render: (row) => row.publishedAt ? h("span", {}, h("span", { class: "mono" }, row.publishedAt)) : "—" },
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
