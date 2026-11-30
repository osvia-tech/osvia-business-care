import { api, badge, button, clear, fmtDate, h } from "../core.js";
import {
  CONTRACT_TYPES, orgFilterConfig, resourceSection, sectionHeader, todayInput, treeOptions,
} from "./shared.js";

export async function vendorsSection(main, query) {
  clear(main, ...sectionHeader("Vendors & contracts", "Supplier register, insurance and licence expiry, service categories, negotiated contracts and recorded performance.", "vendors"), h("div", { class: "loading" }, "Loading vendor records…"));
  try {
    const properties = await treeOptions("properties");
    const vendors = resourceSection({
      title: "Vendor register", singular: "vendor", endpoint: "/api/property/vendors",
      columns: [
        { label: "Vendor", sort: "name", key: "name" },
        { label: "Trades", sort: "trade", key: "trades" },
        { label: "Contact", render: (row) => h("div", {}, row.contactName || "—", row.phone ? h("small", { class: "muted block" }, row.phone) : null) },
        { label: "Insurance", sort: "name", render: (row) => row.insuranceExpiry ? fmtDate(row.insuranceExpiry) : "Not recorded" },
        { label: "Rating", sort: "rating", render: (row) => row.rating ? `${row.rating} / 5` : "—" },
        { label: "Status", render: (row) => h("div", {}, badge(row.blacklisted ? "refused" : row.active ? "active" : "cancelled"), h("small", { class: "muted block" }, `${row.activeContracts || 0} active contracts`)) },
      ],
      filters: [
        await orgFilterConfig(),
        { name: "active", label: "Status", value: "", options: [["", "All vendors"], ["active", "Active"], ["inactive", "Inactive"]] },
        { name: "blacklisted", label: "Blacklist", value: "", options: [["", "All"], ["no", "Not blacklisted"], ["yes", "Blacklisted"]] },
      ],
      defaultSort: { key: "name", dir: "asc" },
      fields: async (row) => [
        row ? null : { name: "organizationId", label: "Organization", type: "select", required: true, options: (await orgFilterConfig()).options.filter(([value]) => value) },
        { name: "name", label: "Vendor name", required: true, max: 160 },
        { name: "contactName", label: "Contact person", max: 120 },
        { name: "phone", label: "Phone", max: 40 },
        { name: "email", label: "Email", type: "email", max: 254 },
        { name: "trades", label: "Trades / services", max: 300, placeholder: "electrical, plumbing, HVAC" },
        { name: "registrationNo", label: "Registration number", max: 120 },
        { name: "insuranceExpiry", label: "Insurance expiry", type: "date" },
        { name: "licenceExpiry", label: "Licence expiry", type: "date" },
        { name: "serviceArea", label: "Service area", max: 200 },
        { name: "availability", label: "Availability", max: 200 },
        { name: "rating", label: "Rating (1–5)", type: "number", min: 0, maxValue: 5, step: 1 },
        { name: "blacklisted", label: "Blacklisted", type: "checkbox" },
        { name: "active", label: "Active", type: "checkbox", value: row ? row.active : true },
        { name: "notes", label: "Notes", type: "textarea", max: 2000, full: true },
      ],
      wide: true,
    });

    const contracts = resourceSection({
      title: "Vendor contracts", singular: "contract", endpoint: "/api/property/vendors/contracts",
      columns: [
        { label: "Contract", sort: "title", key: "title" },
        { label: "Vendor", sort: "vendor", key: "vendorName" },
        { label: "Property", key: "propertyName" },
        { label: "Type", render: (row) => badge(row.contractType) },
        { label: "Ends", sort: "end", render: (row) => `${fmtDate(row.endDate)}${row.expiringSoon ? " · soon" : ""}` },
        { label: "Value", sort: "name", render: (row) => `UGX ${row.valueUgx.toLocaleString("en-UG")}` },
        { label: "Status", sort: "status", render: (row) => badge(row.status) },
      ],
      filters: [await orgFilterConfig(), { name: "status", label: "Status", value: "", options: [["", "All statuses"], ["active", "Active"], ["expiring", "Expiring"], ["expired", "Expired"], ["cancelled", "Cancelled"]] }],
      defaultSort: { key: "end", dir: "asc" },
      fields: async () => {
        const list = await api("GET", "/api/property/vendors?limit=100");
        return [
          { name: "vendorId", label: "Vendor", type: "select", required: true, options: [["", "Choose vendor"], ...list.items.map((item) => [String(item.id), item.name])] },
          { name: "propertyId", label: "Property (optional)", type: "select", options: [["", "Organization-wide"], ...properties] },
          { name: "title", label: "Contract title", required: true, max: 160 },
          { name: "contractType", label: "Contract type", type: "select", options: CONTRACT_TYPES.map((value) => [value, value.replaceAll("_", " ")]) },
          { name: "startDate", label: "Start date", type: "date", required: true, value: todayInput() },
          { name: "endDate", label: "End date", type: "date", required: true },
          { name: "valueUgx", label: "Value (UGX)", type: "number", min: 0, value: 0 },
          { name: "renewalNoticeDays", label: "Renewal notice (days)", type: "number", min: 0, value: 30 },
          { name: "status", label: "Status", type: "select", options: [["active", "Active"], ["expiring", "Expiring"], ["expired", "Expired"], ["cancelled", "Cancelled"]] },
          { name: "scope", label: "Scope", type: "textarea", max: 2000, full: true },
        ];
      },
      wide: true,
    });

    clear(main, ...sectionHeader("Vendors & contracts", "Supplier register, insurance and licence expiry, service categories, negotiated contracts and recorded performance.", "vendors"), vendors.el, h("h2", { class: "section-title" }, "Contracts"), contracts.el);
  } catch (error) {
    clear(main, ...sectionHeader("Vendors & contracts", "Supplier register, insurance and licence expiry, service categories, negotiated contracts and recorded performance.", "vendors"), h("div", { class: "banner bad" }, error.message));
  }
}
