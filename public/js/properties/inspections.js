import { api, badge, button, clear, fmtDate, h, staffOptions } from "../core.js";
import {
  FINDING_SEVERITIES, FINDING_STATUSES, INSPECTION_TYPES,
  localDateTime, orgFilterConfig, resourceSection, sectionHeader,
  todayInput, treeOptions,
} from "./shared.js";

const FREQUENCIES = ["weekly", "monthly", "quarterly", "annual", "meter"];
const INSPECTION_STATUSES = ["scheduled", "in_progress", "completed", "overdue", "cancelled"];
const INSPECTION_RESULTS = ["pending", "pass", "fail", "not_applicable"];

export async function inspectionsSection(main, query) {
  clear(main, ...sectionHeader("Inspections & compliance", "Preventive job plans, statutory inspections, checklists, findings and tracked corrective action.", "inspections"), h("div", { class: "loading" }, "Loading inspection records…"));
  try {
    const [properties, roomsAndAssets, inspectors] = await Promise.all([
      treeOptions("properties"), treeOptions("rooms"), staffOptions(),
    ]);
    const assets = await treeOptions("assets");
    const orgOptions = (await orgFilterConfig()).options.filter(([value]) => value);

    const plans = resourceSection({
      title: "Preventive plans", singular: "plan", endpoint: "/api/property/inspections/plans",
      columns: [
        { label: "Plan", sort: "name", key: "name" },
        { label: "Category", sort: "category", key: "category" },
        { label: "Frequency", sort: "frequency", render: (row) => `${row.frequency} × ${row.interval}` },
        { label: "Checklist", render: (row) => `${row.checklist.length} items` },
        { label: "Status", render: (row) => badge(row.active ? "active" : "cancelled") },
      ],
      filters: [await orgFilterConfig()],
      defaultSort: { key: "name", dir: "asc" },
      fields: (row) => [
        row ? null : { name: "organizationId", label: "Organization", type: "select", required: true, options: orgOptions },
        { name: "name", label: "Plan name", required: true, max: 160 },
        { name: "category", label: "Job category", required: true, max: 80, value: "maintenance" },
        { name: "frequency", label: "Frequency", type: "select", options: FREQUENCIES.map((value) => [value, value]) },
        { name: "interval", label: "Every", type: "number", min: 1, maxValue: 52, value: 1 },
        { name: "instructions", label: "Instructions", type: "textarea", max: 4000, full: true },
        { name: "checklist", label: "Checklist (one item per line)", type: "textarea", max: 4000, full: true },
        { name: "active", label: "Active", type: "checkbox", value: row ? row.active : true },
      ],
      rowActions: (row, refresh) => button("Run now", async () => {
        await api("POST", `/api/property/inspections/from-plan/${row.id}`, { dueDate: todayInput() });
        refresh();
        inspections.refresh();
      }, { kind: "small ghost" }),
      wide: true,
    });

    const inspections = resourceSection({
      title: "Inspections", singular: "inspection", endpoint: "/api/property/inspections",
      columns: [
        { label: "Inspection", sort: "title", key: "title" },
        { label: "Location", render: (row) => [row.propertyName, row.roomName, row.assetName].filter(Boolean).join(" / ") || "Organization-wide" },
        { label: "Type", sort: "type", render: (row) => badge(row.type) },
        { label: "Due", sort: "due", render: (row) => fmtDate(row.dueDate) },
        { label: "Inspector", key: "inspectorName" },
        { label: "Score", render: (row) => row.score === null ? "—" : `${row.score}%` },
        { label: "Status", sort: "status", render: (row) => badge(row.status) },
      ],
      filters: [
        await orgFilterConfig(),
        { name: "propertyId", label: "Property", value: query.get("propertyId") || "", options: [["", "All properties"], ...properties] },
        { name: "statutory", label: "Compliance", value: "", options: [["", "All"], ["yes", "Statutory only"]] },
        { name: "status", label: "Status", value: "", options: [["", "All statuses"], ...INSPECTION_STATUSES.map((value) => [value, value.replaceAll("_", " ")])] },
      ],
      defaultSort: { key: "due", dir: "asc" },
      fields: (row) => [
        { name: "propertyId", label: "Property", type: "select", options: [["", "Organization-wide"], ...properties], value: row?.propertyId || "" },
        { name: "roomId", label: "Room", type: "select", options: [["", "No specific room"], ...roomsAndAssets], value: row?.roomId || "" },
        { name: "assetId", label: "Asset", type: "select", options: [["", "No specific asset"], ...assets], value: row?.assetId || "" },
        { name: "title", label: "Inspection title", required: true, max: 160 },
        { name: "type", label: "Type", type: "select", options: INSPECTION_TYPES.map((value) => [value, value.replaceAll("_", " ")]) },
        { name: "dueDate", label: "Due date", type: "date", required: true, value: todayInput() },
        { name: "status", label: "Status", type: "select", options: INSPECTION_STATUSES.map((value) => [value, value.replaceAll("_", " ")]) },
        { name: "statutory", label: "Statutory inspection", type: "checkbox" },
        { name: "inspectedBy", label: "Inspector", type: "select", options: [["", "Unassigned"], ...inspectors] },
        { name: "performedAt", label: "Performed at", type: "datetime-local", value: localDateTime(row?.performedAt) },
        { name: "nextDue", label: "Next due", type: "date" },
        { name: "score", label: "Score (%)", type: "number", min: 0, maxValue: 100 },
        { name: "findingsSummary", label: "Findings summary", type: "textarea", max: 2000, full: true },
        { name: "notes", label: "Notes", type: "textarea", max: 2000, full: true },
        { name: "items", label: "Checklist (one item per line)", type: "textarea", max: 4000, full: true },
      ],
      wide: true,
    });

    const checklist = resourceSection({
      title: "Checklist results", singular: "checklist item", endpoint: "/api/property/inspections/items",
      columns: [
        { label: "Inspection", sort: "inspection", key: "inspectionTitle" },
        { label: "Item", sort: "item", key: "label" },
        { label: "Result", sort: "result", render: (row) => badge(row.result) },
        { label: "Note", key: "note" },
      ],
      filters: [await orgFilterConfig(), { name: "result", label: "Result", value: "", options: [["", "All results"], ...INSPECTION_RESULTS.map((value) => [value, value.replaceAll("_", " ")])] }],
      defaultSort: { key: "item", dir: "asc" },
      canCreate: false,
      fields: [
        { name: "result", label: "Result", type: "select", required: true, options: INSPECTION_RESULTS.map((value) => [value, value.replaceAll("_", " ")]) },
        { name: "note", label: "Note", type: "textarea", max: 1000, full: true },
      ],
    });

    const findings = resourceSection({
      title: "Findings & corrective action", singular: "finding", endpoint: "/api/property/inspections/findings",
      columns: [
        { label: "Finding", sort: "title", key: "title" },
        { label: "Inspection", key: "inspectionTitle" },
        { label: "Severity", sort: "severity", render: (row) => badge(row.severity) },
        { label: "Due", sort: "due", render: (row) => row.dueDate ? fmtDate(row.dueDate) : "—" },
        { label: "Status", sort: "status", render: (row) => badge(row.status) },
      ],
      filters: [await orgFilterConfig(), { name: "status", label: "Status", value: "", options: [["", "All statuses"], ...FINDING_STATUSES.map((value) => [value, value.replaceAll("_", " ")])] }],
      defaultSort: { key: "due", dir: "asc" },
      fields: async () => {
        const list = await api("GET", "/api/property/inspections?limit=100");
        return [
          { name: "inspectionId", label: "Inspection", type: "select", required: true, options: [["", "Choose inspection"], ...list.items.map((item) => [String(item.id), item.title])] },
          { name: "title", label: "Finding", required: true, max: 200 },
          { name: "severity", label: "Severity", type: "select", options: FINDING_SEVERITIES.map((value) => [value, value]) },
          { name: "status", label: "Status", type: "select", options: FINDING_STATUSES.map((value) => [value, value.replaceAll("_", " ")]) },
          { name: "dueDate", label: "Corrective action due", type: "date" },
          { name: "ownerId", label: "Owner", type: "select", options: [["", "Unassigned"], ...inspectors] },
          { name: "correctiveAction", label: "Corrective action", type: "textarea", max: 2000, full: true },
          { name: "evidenceNote", label: "Evidence / verification note", type: "textarea", max: 2000, full: true },
        ];
      },
      wide: true,
    });

    clear(main, ...sectionHeader("Inspections & compliance", "Preventive job plans, statutory inspections, checklists, findings and tracked corrective action.", "inspections"),
      plans.el, h("h2", { class: "section-title" }, "Inspections"), inspections.el,
      h("h2", { class: "section-title" }, "Checklist results"), checklist.el,
      h("h2", { class: "section-title" }, "Findings & corrective action"), findings.el);
  } catch (error) {
    clear(main, ...sectionHeader("Inspections & compliance", "Preventive job plans, statutory inspections, checklists, findings and tracked corrective action.", "inspections"), h("div", { class: "banner bad" }, error.message));
  }
}
