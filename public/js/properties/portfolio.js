import { api, badge, button, card, clear, empty, enumOptions, errorBox, formDialog, h, label, pageHeader, stat, toast } from "../core.js";
import { ASSET_CATEGORIES, CONDITIONS, OPERATIONAL, PROPERTY_TYPES, chooseOrg, fetchTree, flattenLocations, sectionHeader, tabs } from "./shared.js";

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

export async function locationsPage(main, query) {
  clear(main, ...sectionHeader("Property & Facilities", "Map the site hierarchy from property to room, then track facilities equipment and work through OSVIA Maintenance.", "locations", [button("Add property", () => propertyDialog(null, () => locationsPage(main, query)), { kind: "primary", iconName: "plus" })], h("div", { class: "stats" }, stat("Hierarchy", "Property → Building → Floor → Unit → Room", { hint: "The physical location record is separate from map coordinates." })), h("div", { class: "stack" }, h("div", { class: "loading" }, "Loading locations…"))));
  const host = main.querySelector(".stack");
  try {
    const properties = await fetchTree(query.get("organizationId"));
    if (!host.isConnected) return;
    clear(host, properties.length ? properties.map((property) => renderProperty(property, () => locationsPage(main, query))) : empty("No properties registered", "Add a property, then build out its buildings, floors, units and rooms."));
  } catch (error) {
    clear(host, errorBox(error, () => locationsPage(main, query)));
  }
}
