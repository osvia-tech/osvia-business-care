import {
  api, badge, button, card, clear, dataTable, empty, enumOptions, errorBox, fmtDate, formDialog, h,
  isStaff, label, orgOptions, pageHeader, staffOptions, state, stat, toast,
} from "./core.js";

const PROPERTY_TYPES = ["residential", "commercial", "industrial", "mixed_use", "other"];
const ASSET_CATEGORIES = ["hvac", "electrical", "plumbing", "fire_safety", "security", "elevator", "water", "backup_power", "network", "other"];
const CONDITIONS = ["good", "fair", "poor", "unknown"];
const OPERATIONAL = ["in_service", "maintenance", "out_of_service", "retired"];
const PRIORITIES = ["low", "normal", "high", "urgent"];
const TABS = [
  ["locations", "Locations"],
  ["community", "Residents & managers"],
  ["assets", "Infrastructure assets"],
  ["work-orders", "Work orders"],
];

function tabs(active) {
  return h("nav", { class: "tabs" }, TABS.map(([key, text]) => h("a", {
    href: key === "locations" ? "#/properties" : `#/properties?tab=${key}`,
    class: active === key ? "active" : "",
  }, text)));
}

async function chooseOrg(title, callback) {
  const options = await orgOptions();
  formDialog(title, [{ name: "organizationId", label: "Organization", type: "select", required: true, options }], async (values, close) => {
    close();
    await callback(Number(values.organizationId));
  }, { submitLabel: "Continue" });
}

async function fetchTree(organizationId) {
  const query = organizationId ? `?organizationId=${organizationId}` : "";
  return (await api("GET", `/api/properties${query}`)).items;
}

function flattenLocations(properties, activeOnly = false) {
  const rooms = [];
  const assets = [];
  for (const property of properties) if (!activeOnly || property.active) for (const building of property.buildings || []) if (!activeOnly || building.active)
    for (const floor of building.floors || []) if (!activeOnly || floor.active) for (const unit of floor.units || []) if (!activeOnly || unit.active) for (const room of unit.rooms || []) if (!activeOnly || room.active) {
      const path = [property.name, building.name, floor.name, `Unit ${unit.unitNumber}`, room.name].join(" / ");
      rooms.push({ id: room.id, path });
      for (const asset of room.assets || []) assets.push({ ...asset, roomId: room.id, path });
    }
  return { rooms, assets };
}

function propertyDialog(property, onDone) {
  const open = async (organizationId) => {
    const fields = [
      { name: "name", label: "Property name", required: true, max: 160, value: property?.name, placeholder: "e.g. Riverside Business Centre" },
      { name: "propertyType", label: "Property type", type: "select", options: enumOptions(PROPERTY_TYPES), value: property?.propertyType || "commercial" },
      { name: "address", label: "Street address", max: 300, value: property?.address, full: true },
      { name: "notes", label: "Notes", type: "textarea", rows: 2, max: 2000, value: property?.notes, full: true },
      property ? { name: "active", label: "Active", type: "checkbox", value: property.active } : null,
    ].filter(Boolean);
    formDialog(property ? `Edit ${property.name}` : "Add property", fields, async (values, close) => {
      if (property) await api("PATCH", `/api/properties/${property.id}`, values);
      else await api("POST", "/api/properties", { ...values, organizationId });
      close();
      toast("Property saved.");
      onDone();
    }, { wide: true });
  };
  if (property) open(property.organizationId);
  else chooseOrg("Add property for", open);
}

const ENTITY_CONFIG = {
  building: { title: "Building", collection: "buildings", endpoint: "buildings", parentKey: "propertyId", parentLabel: "Property", parentSelect: (p) => [String(p.id), p.name], fields: (row) => [
    { name: "name", label: "Building name", required: true, max: 160, value: row?.name },
    { name: "notes", label: "Notes", type: "textarea", max: 2000, value: row?.notes, full: true },
    row ? { name: "active", label: "Active", type: "checkbox", value: row.active } : null,
  ] },
  floor: { title: "Floor", collection: "floors", endpoint: "floors", parentKey: "buildingId", parentLabel: "Building", fields: (row) => [
    { name: "name", label: "Floor label", required: true, max: 100, value: row?.name, placeholder: "e.g. Ground floor" },
    { name: "floorNumber", label: "Floor number", type: "number", min: -20, maxValue: 300, value: row?.floorNumber ?? "", help: "Basements may use negative numbers." },
    { name: "notes", label: "Notes", type: "textarea", max: 2000, value: row?.notes, full: true },
    row ? { name: "active", label: "Active", type: "checkbox", value: row.active } : null,
  ] },
  unit: { title: "Unit / apartment", collection: "units", endpoint: "units", parentKey: "floorId", parentLabel: "Floor", fields: (row) => [
    { name: "unitNumber", label: "Unit or apartment number", required: true, max: 80, value: row?.unitNumber },
    { name: "unitType", label: "Unit type", required: true, max: 60, value: row?.unitType || "apartment", placeholder: "apartment, office, suite" },
    { name: "notes", label: "Notes", type: "textarea", max: 2000, value: row?.notes, full: true },
    row ? { name: "active", label: "Active", type: "checkbox", value: row.active } : null,
  ] },
  room: { title: "Room", collection: "rooms", endpoint: "rooms", parentKey: "unitId", parentLabel: "Unit / apartment", fields: (row) => [
    { name: "name", label: "Room name", required: true, max: 100, value: row?.name, placeholder: "e.g. Electrical room" },
    { name: "roomType", label: "Room type", required: true, max: 60, value: row?.roomType || "other", placeholder: "office, kitchen, plant room" },
    { name: "notes", label: "Notes", type: "textarea", max: 2000, value: row?.notes, full: true },
    row ? { name: "active", label: "Active", type: "checkbox", value: row.active } : null,
  ] },
};

function entityDialog(kind, parent, row, onDone) {
  const config = ENTITY_CONFIG[kind];
  formDialog(row ? `Edit ${config.title.toLowerCase()}` : `Add ${config.title.toLowerCase()}`, config.fields(row), async (values, close) => {
    if (row) {
      await api("PATCH", `/api/properties/${config.endpoint}/${row.id}`, values);
    } else {
      await api("POST", `/api/properties/${config.endpoint}`, { ...values, [config.parentKey]: parent.id });
    }
    close();
    toast(`${config.title} saved.`);
    onDone();
  }, { wide: true });
}

function editAssetDialog(asset, onDone) {
  formDialog(`Edit ${asset.name}`, [
    { name: "name", label: "Asset name", required: true, max: 160, value: asset.name },
    { name: "category", label: "Category", type: "select", options: enumOptions(ASSET_CATEGORIES), value: asset.category },
    { name: "assetTag", label: "Asset tag", max: 80, value: asset.assetTag },
    { name: "manufacturer", label: "Manufacturer", max: 120, value: asset.manufacturer },
    { name: "model", label: "Model", max: 120, value: asset.model },
    { name: "serialNumber", label: "Serial number", max: 120, value: asset.serialNumber },
    { name: "condition", label: "Condition", type: "select", options: enumOptions(CONDITIONS), value: asset.condition },
    { name: "operationalStatus", label: "Operational status", type: "select", options: enumOptions(OPERATIONAL), value: asset.operationalStatus },
    { name: "installDate", label: "Install date", type: "date", value: asset.installDate },
    { name: "warrantyExpiry", label: "Warranty expiry", type: "date", value: asset.warrantyExpiry },
    { name: "notes", label: "Notes", type: "textarea", rows: 2, max: 2000, value: asset.notes, full: true },
    { name: "active", label: "Active", type: "checkbox", value: asset.active },
  ], async (values, close) => {
    await api("PATCH", `/api/properties/assets/${asset.id}`, values);
    close();
    toast("Facility asset updated.");
    onDone();
  }, { wide: true });
}

function renderProperty(property, reload) {
  const add = (kind, parent) => button(`Add ${ENTITY_CONFIG[kind].title}`, () => entityDialog(kind, parent, null, reload), { kind: "ghost small", iconName: "plus" });
  const roomsFor = (unit) => (unit.rooms || []).map((room) => card(`${room.name} · ${room.roomType}`, [
    room.notes ? h("p", { class: "muted small" }, room.notes) : null,
    room.assets?.length ? h("ul", { class: "mini-list" }, room.assets.map((asset) => h("li", {}, h("span", { class: "grow" }, asset.name), badge(asset.operationalStatus), asset.deviceName ? h("small", { class: "muted" }, `Device: ${asset.deviceName}`) : null))) : empty("No assets in this room"),
    button("Add asset", () => addAssetDialog(reload, { organizationId: property.organizationId, roomId: room.id }), { kind: "ghost small", iconName: "plus" }),
  ], { cls: "subtle", actions: [button("Edit room", () => entityDialog("room", null, room, reload), { kind: "ghost small" })] }));
  const unitsFor = (floor) => (floor.units || []).map((unit) => {
    const rooms = roomsFor(unit);
    return card(`${unit.unitNumber} · ${unit.unitType}`, rooms.length ? rooms : [empty("No rooms yet", "Add rooms to record physical spaces and equipment locations.")], {
      cls: "subtle",
      actions: [button("Edit unit", () => entityDialog("unit", null, unit, reload), { kind: "ghost small" }), add("room", unit)],
    });
  });
  const floorsFor = (building) => (building.floors || []).map((floor) => {
    const units = unitsFor(floor);
    return card(`${floor.name}${floor.floorNumber !== null && floor.floorNumber !== undefined ? ` · ${floor.floorNumber}` : ""}`, units.length ? units : [empty("No units yet", "Add a unit or apartment on this floor.")], {
      cls: "subtle",
      actions: [button("Edit floor", () => entityDialog("floor", null, floor, reload), { kind: "ghost small" }), add("unit", floor)],
    });
  });
  const nested = (property.buildings || []).map((building) => {
    const floors = floorsFor(building);
    return card(building.name, [
      building.notes ? h("p", { class: "muted small" }, building.notes) : null,
      ...(floors.length ? floors : [empty("No floors yet", "Add floors to this building.")]),
    ], { cls: "subtle", actions: [button("Edit building", () => entityDialog("building", null, building, reload), { kind: "ghost small" }), add("floor", building)] });
  });
  return card(property.name, [
    h("p", { class: "muted small" }, `${label(property.propertyType)}${property.address ? ` · ${property.address}` : ""} · ${property.organizationName}${property.active ? "" : " · Inactive"}`),
    property.notes ? h("p", {}, property.notes) : null,
    nested.length ? nested : empty("No buildings yet", "Start by adding a building, then floors, units and rooms."),
  ], { actions: [
    button("Edit property", () => propertyDialog(property, reload), { kind: "ghost small" }),
    button("Residents & managers", () => { location.hash = `#/properties?tab=community&propertyId=${property.id}`; }, { kind: "ghost small", iconName: "users" }),
    add("building", property),
  ] });
}

function unitsForProperty(property) {
  return (property.buildings || []).flatMap((building) => (building.floors || []).flatMap((floor) => (floor.units || []).map((unit) => ({
    id: unit.id,
    label: `${building.name} / ${floor.name} / Unit ${unit.unitNumber}`,
  }))));
}

async function communityPage(main, query) {
  const propertyId = Number(query.get("propertyId") || 0);
  clear(main, pageHeader("Residents & managers", "Keep occupancy and accountable site leadership attached to each property. Resident portal access is enabled by matching the resident’s verified account email to an active occupancy record."), tabs("community"), h("div", { class: "stack" }, h("div", { class: "loading" }, "Loading community records…")));
  const host = main.querySelector(".stack");
  try {
    const properties = await fetchTree();
    if (!host.isConnected) return;
    if (!propertyId) {
      clear(host, properties.length ? properties.map((property) => card(property.name, [
        h("p", { class: "muted small" }, `${property.organizationName} · ${property.address || label(property.propertyType)}`),
      ], { actions: [button("Manage community", () => { location.hash = `#/properties?tab=community&propertyId=${property.id}`; }, { kind: "primary small", iconName: "users" })] })) : empty("No properties registered", "Add a property before managing residents."));
      return;
    }
    const property = properties.find((item) => item.id === propertyId);
    if (!property) throw new Error("Property not found. Return to the community list and choose an active property.");
    const [residentsData, managersData, managersOptions] = await Promise.all([
      api("GET", `/api/properties/residents?propertyId=${property.id}`),
      api("GET", `/api/properties/managers?propertyId=${property.id}`),
      staffOptions(),
    ]);
    const units = unitsForProperty(property);
    const residents = residentsData.items;
    const managers = managersData.items;
    const addResident = button("Add resident", () => {
      if (!units.length) throw new Error("Add at least one unit or apartment to this property first.");
      formDialog("Register resident or occupant", [
        { name: "unitId", label: "Unit / apartment", type: "select", required: true, options: units.map((unit) => [String(unit.id), unit.label]) },
        { name: "name", label: "Full name", required: true, max: 120 },
        { name: "email", label: "Account email", type: "email", required: true, max: 254, help: "Use the same email as their OSVIA resident account to enable authenticated issue reporting." },
        { name: "phone", label: "Phone", type: "tel", max: 40 },
        { name: "residentType", label: "Relationship", type: "select", options: [["tenant", "Tenant"], ["owner", "Owner"], ["household_member", "Household member"]] },
        { name: "moveInDate", label: "Move-in date", type: "date" },
        { name: "notes", label: "Notes", type: "textarea", max: 2000, full: true },
      ], async (values, close) => {
        await api("POST", "/api/properties/residents", { ...values, unitId: Number(values.unitId) });
        close();
        toast("Resident occupancy saved.");
        await communityPage(main, query);
      }, { wide: true, intro: "Occupancy records do not create a login. Invite residents through OSVIA user invitations separately; matching an active account email enables home-issue reporting." });
    }, { kind: "primary small", iconName: "plus" });
    const assignManager = button("Assign community manager", () => {
      const available = managersOptions.filter(([id]) => !managers.some((manager) => manager.userId === Number(id)));
      if (!available.length) throw new Error("No unassigned OSVIA staff accounts are available.");
      formDialog("Assign property manager", [
        { name: "userId", label: "OSVIA staff member", type: "select", required: true, options: available },
        { name: "role", label: "Responsibility", type: "select", options: [["community_manager", "Community manager"], ["site_manager", "Site manager"], ["maintenance_contact", "Maintenance contact"]] },
      ], async (values, close) => {
        await api("POST", "/api/properties/managers", { propertyId: property.id, userId: Number(values.userId), role: values.role });
        close();
        toast("Property manager assigned.");
        await communityPage(main, query);
      });
    }, { kind: "ghost small", iconName: "users" });
    const residentCards = residents.length ? residents.map((resident) => card(resident.name, [
      h("p", { class: "muted small" }, `${label(resident.residentType)} · ${resident.location}`),
      h("p", { class: "small" }, h("a", { href: `mailto:${resident.email}` }, resident.email), resident.phone ? ` · ${resident.phone}` : ""),
      h("p", { class: "small" }, `Status: ${label(resident.status)}${resident.moveInDate ? ` · Since ${fmtDate(resident.moveInDate)}` : ""}`),
    ], { cls: "subtle", actions: resident.status === "active" ? [button("Mark moved out", async () => {
      await api("PATCH", `/api/properties/residents/${resident.id}`, { status: "moved_out", moveOutDate: new Date().toISOString().slice(0, 10) });
      toast("Occupancy closed.");
      await communityPage(main, query);
    }, { kind: "ghost small" })] : [] })) : empty("No residents registered", "Add occupants to associate units with the right people and enable verified service requests.");
    const managerCards = managers.length ? managers.map((manager) => card(manager.name, [
      h("p", { class: "muted small" }, `${label(manager.role)} · ${manager.email} · ${label(manager.accountRole)}`),
    ], { cls: "subtle", actions: [button("Remove assignment", async () => {
      await api("DELETE", `/api/properties/managers/${manager.id}`);
      toast("Manager assignment removed.");
      await communityPage(main, query);
    }, { kind: "ghost small" })] })) : empty("No managers assigned", "Assign an OSVIA staff member as community manager, site manager, or maintenance contact.");
    clear(host,
      h("a", { href: "#/properties?tab=community", class: "back" }, "← All communities"),
      pageHeader(property.name, `${property.organizationName} · Community operations. Manager assignments provide accountability and notifications; they do not grant extra login permissions.`, [addResident, assignManager]),
      h("div", { class: "detail" }, h("section", { class: "detail-main stack" }, card(`Residents (${residents.length})`, residentCards), card("Property team", managerCards))));
  } catch (error) {
    clear(host, errorBox(error, () => communityPage(main, query)));
  }
}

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

export async function propertiesPage(main, query) {
  if (!isStaff()) {
    clear(main, pageHeader("Property & Facilities"), empty("Staff access only"));
    return;
  }
  const tab = query.get("tab") || "locations";
  if (tab === "community") return communityPage(main, query);
  if (tab === "assets") return assetsPage(main, query);
  if (tab === "work-orders") return workOrdersPage(main);
  clear(main, pageHeader("Property & Facilities", "Map the site hierarchy from property to room, then track facilities equipment and work through OSVIA Maintenance.", [button("Add property", () => propertyDialog(null, () => propertiesPage(main, query)), { kind: "primary", iconName: "plus" })]), tabs("locations"), h("div", { class: "stats" }, stat("Hierarchy", "Property → Building → Floor → Unit → Room", { hint: "The physical location record is separate from map coordinates." })), h("div", { class: "stack" }, h("div", { class: "loading" }, "Loading locations…")));
  const host = main.querySelector(".stack");
  try {
    const properties = await fetchTree(query.get("organizationId"));
    if (!host.isConnected) return;
    clear(host, properties.length ? properties.map((property) => renderProperty(property, () => propertiesPage(main, query))) : empty("No properties registered", "Add a property, then build out its buildings, floors, units and rooms."));
  } catch (error) {
    clear(host, errorBox(error, () => propertiesPage(main, query)));
  }
}
