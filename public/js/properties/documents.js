import { api, badge, clear, fmtDate, h } from "../core.js";
import {
  DOCUMENT_ACCESS, DOCUMENT_CATEGORIES, orgFilterConfig, resourceSection, sectionHeader, treeOptions,
} from "./shared.js";

export async function documentsSection(main, query) {
  clear(main, ...sectionHeader("Documents", "Deeds, leases, permits, policies, insurance and contracts with expiry tracking and access roles.", "documents"), h("div", { class: "loading" }, "Loading documents…"));
  try {
    const properties = await treeOptions("properties");
    const units = await treeOptions("units");
    const leases = await api("GET", "/api/property/tenancy/leases?limit=100").then((data) => data.items.map((item) => [String(item.id), `${item.leaseNumber} · ${item.residentName}`]));
    const vendors = await api("GET", "/api/property/vendors?limit=100").then((data) => data.items.map((item) => [String(item.id), item.name]));

    const documents = resourceSection({
      title: "Document register", singular: "document", endpoint: "/api/property/documents",
      columns: [
        { label: "Title", sort: "title", key: "title" },
        { label: "Category", sort: "category", render: (row) => badge(row.category) },
        { label: "Property", key: "propertyName" },
        { label: "Reference", key: "reference" },
        { label: "Expires", sort: "expires", render: (row) => row.expiresAt ? `${fmtDate(row.expiresAt)}${row.expiringSoon ? " · soon" : ""}` : "No expiry" },
        { label: "Access", sort: "access", render: (row) => badge(row.accessRole) },
      ],
      filters: [
        await orgFilterConfig(),
        { name: "propertyId", label: "Property", value: query.get("propertyId") || "", options: [["", "All properties"], ...properties] },
        { name: "category", label: "Category", value: "", options: [["", "All categories"], ...DOCUMENT_CATEGORIES.map((value) => [value, value.replaceAll("_", " ")])] },
        { name: "expiring", label: "Expiry", value: "", options: [["", "All"], ["yes", "Expiring in 60 days"]] },
      ],
      defaultSort: { key: "title", dir: "asc" },
      fields: (row) => [
        { name: "propertyId", label: "Property", type: "select", options: [["", "No specific property"], ...properties], value: row?.propertyId || "" },
        { name: "unitId", label: "Unit", type: "select", options: [["", "No specific unit"], ...units], value: row?.unitId || "" },
        { name: "leaseId", label: "Lease", type: "select", options: [["", "No linked lease"], ...leases], value: row?.leaseId || "" },
        { name: "vendorId", label: "Vendor", type: "select", options: [["", "No linked vendor"], ...vendors], value: row?.vendorId || "" },
        { name: "title", label: "Title", required: true, max: 200 },
        { name: "category", label: "Category", type: "select", options: DOCUMENT_CATEGORIES.map((value) => [value, value.replaceAll("_", " ")]) },
        { name: "reference", label: "Reference", max: 160 },
        { name: "version", label: "Version", max: 40 },
        { name: "accessRole", label: "Who can see it", type: "select", options: DOCUMENT_ACCESS.map((value) => [value, value]) },
        { name: "expiresAt", label: "Expiry date", type: "date" },
        { name: "notes", label: "Notes", type: "textarea", max: 2000, full: true },
      ],
      wide: true,
    });
    clear(main, ...sectionHeader("Documents", "Deeds, leases, permits, policies, insurance and contracts with expiry tracking and access roles.", "documents"), documents.el);
  } catch (error) {
    clear(main, ...sectionHeader("Documents", "Deeds, leases, permits, policies, insurance and contracts with expiry tracking and access roles.", "documents"), h("div", { class: "banner bad" }, error.message));
  }
}
