import { api, badge, clear, formDialog, h, toast } from "../core.js";
import {
  CHARGE_BASES, CHARGE_STATUSES, CHARGE_TYPES, METER_UNITS, UTILITY_TYPES,
  localDateTime, moneyText, orgFilterConfig, resourceSection, sectionHeader,
  todayInput, treeOptions,
} from "./shared.js";

export async function utilitiesSection(main, query) {
  clear(main, ...sectionHeader("Utilities & charges", "Meters, readings, levies, rents, sinking funds and arrears with auditable allocation.", "utilities"), h("div", { class: "loading" }, "Loading utility records…"));
  try {
    const properties = await treeOptions("properties");
    const rooms = await treeOptions("rooms");
    const assets = await treeOptions("assets");
    const residents = [];
    for (const property of properties) {
      const data = await api("GET", `/api/properties/residents?propertyId=${property[0]}`).catch(() => ({ items: [] }));
      residents.push(...data.items.map((item) => [String(item.id), `${item.name} · Unit ${item.unitNumber}`]));
    }

    const meters = resourceSection({
      title: "Utility meters", singular: "meter", endpoint: "/api/property/utilities/meters",
      columns: [
        { label: "Meter", sort: "number", key: "meterNumber" },
        { label: "Utility", sort: "type", render: (row) => badge(row.utilityType) },
        { label: "Property", sort: "property", key: "propertyName" },
        { label: "Room", key: "roomName" },
        { label: "Unit", key: "unit" },
        { label: "Provider", key: "provider" },
      ],
      filters: [await orgFilterConfig(), { name: "propertyId", label: "Property", value: query.get("propertyId") || "", options: [["", "All properties"], ...properties] }],
      defaultSort: { key: "number", dir: "asc" },
      fields: [
        { name: "propertyId", label: "Property", type: "select", required: true, options: [["", "Choose property"], ...properties] },
        { name: "roomId", label: "Room (optional)", type: "select", options: [["", "No room"], ...rooms] },
        { name: "assetId", label: "Linked asset (optional)", type: "select", options: [["", "No asset"], ...assets] },
        { name: "meterNumber", label: "Meter number", required: true, max: 80 },
        { name: "utilityType", label: "Utility", type: "select", options: UTILITY_TYPES.map((value) => [value, value]) },
        { name: "unit", label: "Reading unit", type: "select", options: METER_UNITS.map((value) => [value, value]) },
        { name: "provider", label: "Provider", max: 160 },
        { name: "active", label: "Active", type: "checkbox", value: true },
      ],
      wide: true,
    });

    const readings = resourceSection({
      title: "Meter readings", singular: "reading", endpoint: "/api/property/utilities/readings",
      columns: [
        { label: "Read at", sort: "time", render: (row) => h("div", {}, new Date(row.readingAt).toLocaleString(), h("small", { class: "muted block" }, row.propertyName)) },
        { label: "Meter", sort: "number", key: "meterNumber" },
        { label: "Utility", key: "utilityType" },
        { label: "Reading", render: (row) => `${row.reading} ${row.unit}` },
        { label: "Usage", render: (row) => row.usage === null ? "First reading" : `${row.usage} ${row.unit}` },
        { label: "Note", key: "note" },
      ],
      filters: [await orgFilterConfig()],
      defaultSort: { key: "time", dir: "desc" },
      canEdit: false,
      fields: async () => {
        const list = await api("GET", "/api/property/utilities/meters?limit=100");
        return [
          { name: "meterId", label: "Meter", type: "select", required: true, options: [["", "Choose meter"], ...list.items.map((item) => [String(item.id), `${item.meterNumber} · ${item.propertyName}`])] },
          { name: "reading", label: "Reading", type: "number", min: 0, step: "any", required: true },
          { name: "readingAt", label: "Read at", type: "datetime-local", required: true, value: localDateTime(new Date().toISOString()) },
          { name: "note", label: "Note", max: 500 },
        ];
      },
      wide: true,
    });

    const charges = resourceSection({
      title: "Charges & arrears", singular: "charge", endpoint: "/api/property/utilities/charges",
      columns: [
        { label: "Charge", sort: "type", render: (row) => h("div", {}, row.reference || row.chargeType.replaceAll("_", " "), h("small", { class: "muted block" }, row.propertyName)) },
        { label: "Resident", sort: "resident", key: "residentName" },
        { label: "Period", render: (row) => `${row.periodStart} → ${row.periodEnd}` },
        { label: "Amount", sort: "amount", render: (row) => moneyText(row.amountUgx) },
        { label: "Due", sort: "due", render: (row) => `${row.dueDate}${row.overdue ? " · overdue" : ""}` },
        { label: "Status", sort: "status", render: (row) => badge(row.status) },
      ],
      filters: [
        await orgFilterConfig(),
        { name: "propertyId", label: "Property", value: query.get("propertyId") || "", options: [["", "All properties"], ...properties] },
        { name: "chargeType", label: "Type", value: "", options: [["", "All types"], ...CHARGE_TYPES.map((value) => [value, value.replaceAll("_", " ")])] },
        { name: "status", label: "Status", value: "", options: [["", "All statuses"], ...CHARGE_STATUSES.map((value) => [value, value])] },
        { name: "overdue", label: "Arrears", value: "", options: [["", "All"], ["yes", "Overdue only"]] },
      ],
      defaultSort: { key: "due", dir: "desc" },
      fields: async (row) => [
        { name: "propertyId", label: "Property", type: "select", required: true, options: [["", "Choose property"], ...properties], value: row?.propertyId || "" },
        { name: "unitId", label: "Unit (optional)", type: "select", options: [["", "No unit"], ...await treeOptions("units")], value: row?.unitId || "" },
        { name: "residentId", label: "Resident (optional)", type: "select", options: [["", "No resident"], ...residents], value: row?.residentId || "" },
        { name: "chargeType", label: "Charge type", type: "select", options: CHARGE_TYPES.map((value) => [value, value.replaceAll("_", " ")]) },
        { name: "periodStart", label: "Period start", type: "date", required: true, value: todayInput() },
        { name: "periodEnd", label: "Period end", type: "date", required: true },
        { name: "amountUgx", label: "Amount (UGX)", type: "number", min: 0, required: true },
        { name: "dueDate", label: "Due date", type: "date", required: true },
        { name: "basis", label: "Basis", type: "select", options: CHARGE_BASES.map((value) => [value, value.replaceAll("_", " ")]) },
        { name: "status", label: "Status", type: "select", options: CHARGE_STATUSES.map((value) => [value, value]) },
        { name: "reference", label: "Reference", max: 120 },
        { name: "notes", label: "Notes", type: "textarea", max: 2000, full: true },
      ],
      wide: true,
    });

    const generate = () => formDialog("Generate charges across active tenancies", [
      { name: "propertyId", label: "Property", type: "select", required: true, options: [["", "Choose property"], ...properties] },
      { name: "chargeType", label: "Charge type", type: "select", required: true, options: CHARGE_TYPES.map((value) => [value, value.replaceAll("_", " ")]) },
      { name: "basis", label: "Allocation basis", type: "select", options: CHARGE_BASES.map((value) => [value, value.replaceAll("_", " ")]) },
      { name: "periodStart", label: "Period start", type: "date", required: true, value: todayInput() },
      { name: "periodEnd", label: "Period end", type: "date", required: true },
      { name: "dueDate", label: "Due date", type: "date", required: true },
      { name: "amountUgx", label: "Total to allocate (UGX)", type: "number", min: 0, required: true },
      { name: "reference", label: "Reference (optional)", max: 120 },
      { name: "notes", label: "Notes", type: "textarea", max: 2000, full: true },
    ], async (values, close) => {
      await api("POST", "/api/property/utilities/charges/generate", { ...values, propertyId: Number(values.propertyId), amountUgx: Number(values.amountUgx) });
      close();
      toast("Charges generated.");
      charges.refresh();
    }, { wide: true, intro: "Charges are allocated equally, by unit factor or by floor area and recorded as drafts for review. No money is collected here." });

    clear(main, ...sectionHeader("Utilities & charges", "Meters, readings, levies, rents, sinking funds and arrears with auditable allocation.", "utilities", [h("button", { class: "button primary", type: "button", onclick: generate }, "Generate charges")]),
      meters.el, h("h2", { class: "section-title" }, "Meter readings"), readings.el,
      h("h2", { class: "section-title" }, "Charges & arrears"), charges.el);
  } catch (error) {
    clear(main, ...sectionHeader("Utilities & charges", "Meters, readings, levies, rents, sinking funds and arrears with auditable allocation.", "utilities"), h("div", { class: "banner bad" }, error.message));
  }
}
