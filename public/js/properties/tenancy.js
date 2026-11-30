import { api, badge, button, clear, fmtDate, h, pageHeader, stat } from "../core.js";
import {
  LEASE_STATUSES, OCCUPANCY_EVENTS, h as el, leaseOptions, orgFilterConfig,
  residentOptions, resourceSection, sectionHeader, tabs, todayInput, treeOptions,
} from "./shared.js";

export async function tenancySection(main, query) {
  clear(main, ...sectionHeader("Tenancy & occupancy", "Leases, co-tenants, unit status and auditable move-in/out history.", "tenancy"), h("div", { class: "loading" }, "Loading tenancy records…"));
  try {
    const [properties, residents] = await Promise.all([treeOptions("properties"), residentOptions()]);
    const propertyId = query.get("propertyId") || "";
    let summary = null;
    try {
      summary = propertyId ? await api("GET", `/api/property/tenancy/summary?propertyId=${propertyId}`) : null;
    } catch {
      summary = null;
    }
    const leases = resourceSection({
      title: "Leases", singular: "lease", endpoint: "/api/property/tenancy/leases",
      columns: [
        { label: "Lease", sort: "lease", render: (row) => h("div", {}, h("strong", {}, row.leaseNumber), h("small", { class: "muted block" }, row.location)) },
        { label: "Resident", key: "residentName" },
        { label: "Start", sort: "start", render: (row) => fmtDate(row.startDate) },
        { label: "End", sort: "end", render: (row) => row.endDate ? fmtDate(row.endDate) : "Open-ended" },
        { label: "Rent", sort: "rent", render: (row) => `UGX ${row.rentUgx.toLocaleString("en-UG")}` },
        { label: "Status", sort: "status", render: (row) => badge(row.status) },
      ],
      filters: [
        await orgFilterConfig(),
        { name: "propertyId", label: "Property", value: propertyId, options: [["", "All properties"], ...properties] },
        { name: "status", label: "Status", value: "", options: [["", "All statuses"], ...LEASE_STATUSES.map((value) => [value, value.replaceAll("_", " ")])] },
      ],
      defaultSort: { key: "start", dir: "desc" },
      canEdit: false,
      fields: async () => [
        { name: "propertyId", label: "Property", type: "select", required: true, options: [["", "Choose property"], ...properties] },
        { name: "unitId", label: "Unit", type: "select", required: true, options: [["", "Choose unit"], ...await treeOptions("units")] },
        { name: "residentId", label: "Resident", type: "select", required: true, options: [["", "Choose resident"], ...residents] },
        { name: "leaseNumber", label: "Lease number", required: true, max: 80 },
        { name: "startDate", label: "Start date", type: "date", required: true, value: todayInput() },
        { name: "endDate", label: "End date", type: "date" },
        { name: "rentUgx", label: "Monthly rent (UGX)", type: "number", min: 0, value: 0 },
        { name: "depositUgx", label: "Deposit (UGX)", type: "number", min: 0, value: 0 },
        { name: "noticeDays", label: "Notice days", type: "number", min: 1, value: 30 },
        { name: "status", label: "Status", type: "select", options: LEASE_STATUSES.map((value) => [value, value.replaceAll("_", " ")]) },
        { name: "notes", label: "Notes", type: "textarea", max: 2000, full: true },
      ],
    });
    const occupancy = resourceSection({
      title: "Occupancy history", singular: "occupancy event", endpoint: "/api/property/tenancy/occupancy",
      columns: [
        { label: "Date", sort: "date", render: (row) => fmtDate(row.effectiveDate) },
        { label: "Event", sort: "event", render: (row) => badge(row.event) },
        { label: "Resident", sort: "resident", key: "residentName" },
        { label: "Unit", key: "unitNumber" },
        { label: "Note", key: "note" },
      ],
      filters: [
        await orgFilterConfig(),
        { name: "event", label: "Event", value: "", options: [["", "All events"], ...OCCUPANCY_EVENTS.map((value) => [value, value.replaceAll("_", " ")])] },
      ],
      defaultSort: { key: "date", dir: "desc" },
      canEdit: false,
      fields: async () => [
        { name: "propertyId", label: "Property", type: "select", required: true, options: [["", "Choose property"], ...properties] },
        { name: "unitId", label: "Unit", type: "select", required: true, options: [["", "Choose unit"], ...await treeOptions("units")] },
        { name: "residentId", label: "Resident", type: "select", required: true, options: [["", "Choose resident"], ...residents] },
        { name: "leaseId", label: "Lease (optional)", type: "select", options: [["", "Not linked"], ...await leaseOptions()] },
        { name: "eventType", label: "Event", type: "select", required: true, options: OCCUPANCY_EVENTS.map((value) => [value, value.replaceAll("_", " ")]) },
        { name: "effectiveDate", label: "Effective date", type: "date", required: true, value: todayInput() },
        { name: "note", label: "Note", type: "textarea", max: 1000, full: true },
      ],
    });
    clear(main, ...sectionHeader("Tenancy & occupancy", "Leases, co-tenants, unit status and auditable move-in/out history.", "tenancy"),
      summary ? h("div", { class: "stats" }, stat("Active leases", summary.leases.active || 0), stat("Vacant units", summary.vacantUnits || 0), stat("Expiring in 60 days", summary.expiringSoon || 0)) : null,
      leases.el, h("h2", { class: "section-title" }, "Occupancy history"), occupancy.el);
  } catch (error) {
    clear(main, ...sectionHeader("Tenancy & occupancy", "Leases, co-tenants, unit status and auditable move-in/out history.", "tenancy"), h("div", { class: "banner bad" }, error.message));
  }
}
