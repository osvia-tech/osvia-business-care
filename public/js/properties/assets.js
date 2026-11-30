import { api, badge, button, clear, dataTable, empty, enumOptions, errorBox, fmtDate, formDialog, h, label, orgOptions, pageHeader, staffOptions, toast } from "../core.js";
import { ASSET_CATEGORIES, CONDITIONS, OPERATIONAL, PRIORITIES, chooseOrg, fetchTree, flattenLocations, sectionHeader, tabs } from "./shared.js";

async function addAssetDialog(onDone, preset = null) {
  const open = async (organizationId) => {
    const [properties, devicesData] = await Promise.all([
      fetchTree(organizationId),
      api("GET", `/api/devices?limit=100&organizationId=${organizationId}`),
    ]);
    const { rooms } = flattenLocations(properties, true);
    const { assets } = flattenLocations(properties);
    if (!rooms.length) throw new Error("Add a property, building, floor, unit and room before registering an asset.");
    const linkedIds = new Set(assets.map((asset) => asset.deviceId).filter(Boolean));
    const deviceChoices = devicesData.items.filter((device) => !linkedIds.has(device.id)).map((device) => [String(device.id), `${device.name}${device.assetTag ? ` · ${device.assetTag}` : ""}`]);
    formDialog("Add infrastructure asset", [
      { name: "roomId", label: "Room / physical location", type: "select", required: true, options: rooms.map((room) => [String(room.id), room.path]), value: preset?.roomId ? String(preset.roomId) : "" },
      { name: "name", label: "Asset name", required: true, max: 160, placeholder: "e.g. Main distribution board" },
      { name: "category", label: "Category", type: "select", options: enumOptions(ASSET_CATEGORIES), value: "other" },
      { name: "deviceId", label: "Link to Devices & Assets (optional)", type: "select", options: [["", "No linked IT device"], ...deviceChoices], help: "Link an existing device to keep physical location and IT inventory connected." },
      { name: "assetTag", label: "Asset tag", max: 80 },
      { name: "manufacturer", label: "Manufacturer", max: 120 },
      { name: "model", label: "Model", max: 120 },
      { name: "serialNumber", label: "Serial number", max: 120 },
      { name: "condition", label: "Condition", type: "select", options: enumOptions(CONDITIONS), value: "unknown" },
      { name: "operationalStatus", label: "Operational status", type: "select", options: enumOptions(OPERATIONAL), value: "in_service" },
      { name: "installDate", label: "Install date", type: "date" },
      { name: "warrantyExpiry", label: "Warranty expiry", type: "date" },
      { name: "notes", label: "Notes", type: "textarea", rows: 2, max: 2000, full: true },
    ], async (values, close) => {
      await api("POST", "/api/properties/assets", { ...values, roomId: Number(values.roomId), deviceId: values.deviceId ? Number(values.deviceId) : null });
      close();
      toast("Infrastructure asset saved.");
      onDone();
    }, { wide: true });
  };
  if (preset?.organizationId) await open(preset.organizationId);
  else chooseOrg("Add facility asset for", open);
}

async function assetsPage(main, query) {
  const organizations = await orgOptions(true);
  const selectedOrg = query.get("organizationId") || "";
  const table = dataTable({
    columns: [
      { label: "Asset", sort: "name", render: (asset) => h("div", {}, h("strong", {}, asset.name, asset.active ? null : badge("muted", "Archived")), h("small", { class: "muted block" }, `${label(asset.category)}${asset.assetTag ? ` · ${asset.assetTag}` : ""}`)) },
      { label: "Location", sort: "location", key: "location" },
      { label: "Organization", sort: "organization", key: "organizationName" },
      { label: "Condition", sort: "condition", render: (asset) => label(asset.condition) },
      { label: "Status", sort: "status", render: (asset) => badge(asset.operationalStatus) },
      { label: "Linked device", render: (asset) => asset.deviceName || "—" },
      { label: "Warranty", sort: "warranty", render: (asset) => asset.warrantyExpiry ? fmtDate(asset.warrantyExpiry) : "—" },
      { label: "", render: (asset) => h("div", { class: "row-actions" }, asset.active ? button("Work order", () => workOrderCreate(() => table.refresh(), asset), { kind: "small primary" }) : null, button("Edit", () => editAssetDialog(asset, () => table.refresh()), { kind: "small ghost" })) },
    ],
    filters: [
      { name: "organizationId", label: "Organization", value: selectedOrg, options: organizations },
      { name: "active", label: "Asset status", value: "all", options: [["all", "All assets"], ["active", "Active only"], ["archived", "Archived only"]] },
      { name: "category", label: "Category", value: "", options: enumOptions(ASSET_CATEGORIES, "All categories") },
      { name: "condition", label: "Condition", value: "", options: enumOptions(CONDITIONS, "All conditions") },
      { name: "status", label: "Operational", value: "", options: enumOptions(OPERATIONAL, "All statuses") },
    ],
    defaultSort: { key: "name", dir: "asc" },
    searchPlaceholder: "Search asset, tag, model, room, or property",
    load: (params) => api("GET", `/api/properties/assets?${params}`),
    emptyText: "No assets match these filters. Clear a filter or register an asset from a room.",
  });
  clear(main, pageHeader("Infrastructure assets", "Track HVAC, electrical, life-safety, plumbing, security and other physical systems by room. Search, filter and paginate the register; create a work order directly from an asset.", [button("Add asset", () => addAssetDialog(() => table.refresh()), { kind: "primary", iconName: "plus" })]), tabs("assets"), table.el);
}

function workOrderCreate(onDone, preset = null) {
  const open = async (organizationId) => {
    const [properties, staff] = await Promise.all([fetchTree(organizationId), staffOptions()]);
    const { rooms, assets: allAssets } = flattenLocations(properties, true);
    const assets = allAssets.filter((asset) => asset.active);
    const locationOptions = [
      ...rooms.map((room) => [`room:${room.id}`, `Room · ${room.path}`]),
      ...assets.map((asset) => [`asset:${asset.id}`, `Asset · ${asset.name} · ${asset.path}`]),
    ];
    if (!locationOptions.length) throw new Error("Create the property hierarchy and at least one room before adding a work order.");
    formDialog("Create facilities work order", [
      { name: "title", label: "Work order", required: true, max: 160, placeholder: "e.g. Inspect rooftop HVAC unit" },
      { name: "location", label: "Room or asset", type: "select", required: true, options: locationOptions, value: preset?.id ? `asset:${preset.id}` : "" },
      { name: "dueDate", label: "Target date", type: "date", required: true, value: new Date().toISOString().slice(0, 10) },
      { name: "priority", label: "Priority", type: "select", options: enumOptions(PRIORITIES), value: "normal" },
      { name: "assignedTo", label: "Assigned technician", type: "select", options: [["", "Unassigned"], ...staff] },
      { name: "checklist", label: "Checklist template", type: "textarea", rows: 3, max: 3000, full: true, help: "One check per line; completion outcomes are saved in the shared Maintenance history." },
      { name: "notes", label: "Work description / access notes", type: "textarea", rows: 3, max: 2000, full: true },
    ], async (values, close) => {
      const [type, rawId] = values.location.split(":");
      let propertyRoomId = Number(rawId);
      let facilityAssetId = null;
      if (type === "asset") {
        facilityAssetId = Number(rawId);
        const asset = assets.find((item) => item.id === facilityAssetId);
        propertyRoomId = asset.roomId;
      }
      await api("POST", "/api/maintenance/work-orders", {
        organizationId, title: values.title, dueDate: values.dueDate, priority: values.priority,
        assignedTo: values.assignedTo ? Number(values.assignedTo) : null,
        propertyRoomId, facilityAssetId,
        checklistItems: values.checklist.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
        notes: values.notes,
      });
      close();
      toast("Work order created in the Maintenance system.");
      onDone();
    }, { wide: true });
  };
  if (preset?.organizationId) return open(preset.organizationId);
  return chooseOrg("Create work order for", open);
}

async function editWorkOrder(order, onDone) {
  const technicians = await staffOptions();
  formDialog(`Update: ${order.title}`, [
    { name: "status", label: "Status", type: "select", options: [["open", "Open"], ["in_progress", "In progress"], ["on_hold", "On hold"], ["cancelled", "Cancelled"]], value: order.workOrderStatus },
    { name: "priority", label: "Priority", type: "select", options: enumOptions(PRIORITIES), value: order.priority },
    { name: "dueDate", label: "Target date", type: "date", required: true, value: order.nextDue },
    { name: "assignedTo", label: "Assigned technician", type: "select", options: [["", "Unassigned"], ...technicians], value: order.assignedTo ? String(order.assignedTo) : "" },
  ], async (values, close) => {
    await api("PATCH", `/api/maintenance/work-orders/${order.id}`, { ...values, assignedTo: values.assignedTo ? Number(values.assignedTo) : null });
    close();
    toast("Work order updated.");
    onDone();
  }, { wide: true });
}

function completeWorkOrder(order, onDone) {
  const checklistFields = (order.checklistItems || []).flatMap((item, index) => [
    { name: `result_${index}`, label: item, type: "select", options: [["not_checked", "Not checked"], ["passed", "Passed"], ["issue_found", "Issue found"], ["not_applicable", "Not applicable"]], value: "not_checked" },
    { name: `note_${index}`, label: `Evidence / note · ${item}`, type: "textarea", rows: 2, max: 500 },
  ]);
  formDialog(`Complete: ${order.title}`, [
    { name: "summary", label: "Work performed", type: "textarea", required: true, max: 4000, full: true },
    ...checklistFields,
    { name: "verificationStatus", label: "Post-work check", type: "select", options: [["not_checked", "Not checked"], ["verified", "Passed"], ["issue_found", "Issue found"], ["not_applicable", "Not applicable"]], value: "not_checked" },
    { name: "verificationNote", label: "Evidence or follow-up issue", type: "textarea", rows: 2, max: 2000, full: true },
    { name: "performedAt", label: "Date performed", type: "date", required: true, value: new Date().toISOString().slice(0, 10) },
    { name: "minutesSpent", label: "Time spent (minutes)", type: "number", min: 1, maxValue: 1440 },
  ], async (values, close) => {
    const checklistItems = (order.checklistItems || []).map((item, index) => ({ label: item, result: values[`result_${index}`], note: values[`note_${index}`] || "" }));
    const payload = { ...values, checklistItems, minutesSpent: values.minutesSpent || undefined };
    checklistItems.forEach((_, index) => { delete payload[`result_${index}`]; delete payload[`note_${index}`]; });
    await api("POST", `/api/maintenance/work-orders/${order.id}/complete`, payload);
    close();
    toast("Work completed and added to Maintenance records.");
    onDone();
  }, { wide: true, submitLabel: "Mark complete" });
}

async function workOrdersPage(main) {
  const organizations = await orgOptions(true);
  const table = dataTable({
    columns: [
      { label: "Work order", sort: "title", render: (order) => h("div", {}, h("strong", {}, order.title), h("small", { class: "muted block" }, order.locationLabel || "Location not set"), order.facilityAssetName ? h("small", { class: "muted block" }, `Asset: ${order.facilityAssetName}`) : null, order.notes ? h("small", { class: "muted block" }, order.notes) : null) },
      { label: "Organization", sort: "organization", key: "organizationName" },
      { label: "Priority", sort: "priority", render: (order) => badge(order.priority) },
      { label: "Status", sort: "status", render: (order) => badge(order.workOrderStatus) },
      { label: "Target", sort: "due", render: (order) => order.overdue ? badge("breached", `${order.daysOverdue}d overdue`) : fmtDate(order.nextDue) },
      { label: "Assigned", sort: "assigned", render: (order) => order.assigneeName || "Unassigned" },
      { label: "", render: (order) => h("div", { class: "row-actions" },
        button("Complete", () => completeWorkOrder(order, () => table.refresh()), { kind: "small primary" }),
        button("Update", () => editWorkOrder(order, () => table.refresh()), { kind: "small ghost" })) },
    ],
    filters: [
      { name: "organizationId", label: "Organization", value: "", options: organizations },
      { name: "status", label: "Status", value: "", options: [["", "All statuses"], ["open", "Open"], ["in_progress", "In progress"], ["on_hold", "On hold"]] },
      { name: "priority", label: "Priority", value: "", options: enumOptions(PRIORITIES, "All priorities") },
      { name: "due", label: "Target date", value: "", options: [["", "Any date"], ["overdue", "Overdue"], ["soon", "Due in 7 days"]] },
      { name: "assigned", label: "Technician", value: "", options: [["", "Anyone"], ["me", "Assigned to me"]] },
    ],
    defaultSort: { key: "due", dir: "asc" },
    searchPlaceholder: "Search work order, location, asset, or organization",
    load: (query) => api("GET", `/api/maintenance/work-orders?${query}`),
    emptyText: "No active facilities work orders. Create one from a room or infrastructure asset.",
  });
  clear(main, pageHeader("Facilities work orders", "Search and filter by organization, status, priority, due date or assigned technician. Operational work uses OSVIA's existing Maintenance schedules, checklists, verification outcomes and completed-work history.", [button("Create work order", () => workOrderCreate(() => table.refresh()), { kind: "primary", iconName: "plus" })]), tabs("work-orders"), table.el);
}

export { assetsPage as assetsSection, workOrdersPage as workOrdersSection };
