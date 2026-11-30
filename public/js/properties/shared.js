import {
  api, badge, button, card, currentQuery, dataTable, empty, enumOptions, fmtDate,
  formDialog, h, icon, label, orgOptions, pageHeader, toast,
} from "../core.js";

export const PROPERTY_TYPES = ["residential", "commercial", "industrial", "mixed_use", "other"];
export const ASSET_CATEGORIES = ["hvac", "electrical", "plumbing", "fire_safety", "security", "elevator", "water", "backup_power", "network", "other"];
export const CONDITIONS = ["good", "fair", "poor", "unknown"];
export const OPERATIONAL = ["in_service", "maintenance", "out_of_service", "retired"];
export const PRIORITIES = ["low", "normal", "high", "urgent"];
export const LEASE_STATUSES = ["draft", "active", "pending", "expired", "terminated"];
export const OCCUPANCY_EVENTS = ["move_in", "move_out", "transfer", "lease_start", "lease_end"];
export const CONTRACT_TYPES = ["amc", "sla", "one_off", "framework"];
export const INSPECTION_TYPES = ["fire", "electrical", "lift", "generator", "water", "safety", "routine", "handover", "other"];
export const FINDING_SEVERITIES = ["low", "medium", "high", "critical"];
export const FINDING_STATUSES = ["open", "in_progress", "closed"];
export const VISITOR_STATUSES = ["planned", "active", "completed", "cancelled", "refused"];
export const GATE_DIRECTIONS = ["in", "out"];
export const BOOKING_STATUSES = ["requested", "confirmed", "cancelled", "completed"];
export const DOCUMENT_CATEGORIES = ["deed", "lease", "bylaw", "contract", "insurance", "invoice", "permit", "policy", "other"];
export const DOCUMENT_ACCESS = ["staff", "community", "resident", "public"];
export const UTILITY_TYPES = ["water", "electricity", "gas", "solar", "waste"];
export const METER_UNITS = ["kwh", "litres", "m3", "units"];
export const CHARGE_TYPES = ["levy", "rent", "water", "electricity", "sinking_fund", "penalty", "other"];
export const CHARGE_BASES = ["equal", "unit_factor", "floor_area", "meter", "manual"];
export const CHARGE_STATUSES = ["draft", "issued", "paid", "void"];
export const AUDIENCES = ["all", "owners", "tenants", "unit", "staff"];
export const ANNOUNCEMENT_PRIORITIES = ["normal", "important", "emergency"];

export const PROPERTY_GROUPS = [
  { label: "Overview", items: [["overview", "Property overview"]] },
  { label: "Portfolio & people", items: [["locations", "Portfolio & locations"], ["community", "Residents & managers"], ["tenancy", "Tenancy & occupancy"]] },
  { label: "Facilities operations", items: [["work-orders", "Work orders"], ["assets", "Infrastructure assets"], ["vendors", "Vendors & contracts"], ["utilities", "Utilities & charges"]] },
  { label: "Compliance & risk", items: [["inspections", "Inspections & compliance"], ["documents", "Documents"], ["gate", "Gate & visitor"]] },
  { label: "Community services", items: [["amenities", "Amenities & bookings"], ["communication", "Communication"]] },
];

export const RESIDENT_GROUPS = [
  { label: "My property", items: [["overview", "Overview"], ["residence", "My residence"], ["documents", "Documents"]] },
  { label: "Services", items: [["work-orders", "My work orders"], ["bookings", "Bookings & amenities"], ["visits", "Visitor passes"], ["charges", "Charges & leases"]] },
  { label: "Updates", items: [["notices", "Announcements"]] },
];

function propertyHref(tab) {
  const query = currentQuery();
  query.set("tab", tab);
  return `#/properties?${query.toString()}`;
}

export function propertyMenu(active, groups = PROPERTY_GROUPS) {
  return h("aside", { class: "property-menu", "aria-label": "Property sections" }, h("div", { class: "property-menu-head" }, icon("building"), h("strong", {}, "Property workspace")), groups.map((group) => {
    const containsActive = group.items.some(([key]) => key === active);
    return h("details", { class: "property-menu-group", open: containsActive }, h("summary", {}, group.label), h("div", { class: "property-menu-links" }, group.items.map(([key, text]) => h("a", {
      href: propertyHref(key),
      class: active === key ? "active" : "",
      "aria-current": active === key ? "page" : null,
    }, text))));
  }));
}

export function sectionHeader(title, description, active, actions = [], groupsOrContent = PROPERTY_GROUPS, ...rest) {
  const isGroups = Array.isArray(groupsOrContent) && groupsOrContent.every((group) => group && Array.isArray(group.items));
  const groups = isGroups ? groupsOrContent : PROPERTY_GROUPS;
  const content = isGroups ? rest : [groupsOrContent, ...rest];
  return [h("div", { class: "property-layout" },
    propertyMenu(active, groups),
    h("div", { class: "property-content" }, pageHeader(title, description, actions), ...content),
  )];
}

export function tabs(active, items = PROPERTY_GROUPS.flatMap((group) => group.items)) {
  return propertyMenu(active, [{ label: "Sections", items }]);
}

export async function chooseOrg(title, callback) {
  const options = await orgOptions();
  formDialog(title, [{ name: "organizationId", label: "Organization", type: "select", required: true, options }], async (values, close) => {
    close();
    await callback(Number(values.organizationId));
  }, { submitLabel: "Continue" });
}

export async function fetchTree(organizationId) {
  const query = organizationId ? `?organizationId=${organizationId}` : "";
  return (await api("GET", `/api/properties${query}`)).items;
}

export function flattenLocations(properties, activeOnly = false) {
  const rooms = [];
  const assets = [];
  for (const property of properties) if (!activeOnly || property.active) for (const building of property.buildings || []) if (!activeOnly || building.active)
    for (const floor of building.floors || []) if (!activeOnly || floor.active) for (const unit of floor.units || []) if (!activeOnly || unit.active) for (const room of unit.rooms || []) if (!activeOnly || room.active) {
      const path = [property.name, building.name, floor.name, `Unit ${unit.unitNumber}`, room.name].join(" / ");
      rooms.push({ id: room.id, path, unit });
      for (const asset of room.assets || []) assets.push({ ...asset, roomId: room.id, path });
    }
  return { rooms, assets };
}

export async function treeOptions(kind = "properties") {
  const properties = await fetchTree();
  if (kind === "properties") return properties.map((property) => [String(property.id), property.name]);
  const units = [];
  const rooms = [];
  const assets = [];
  for (const property of properties) for (const building of property.buildings || []) for (const floor of building.floors || []) for (const unit of floor.units || []) {
    units.push([String(unit.id), `${property.name} / ${building.name} / Unit ${unit.unitNumber}`]);
    for (const room of unit.rooms || []) {
      rooms.push([String(room.id), `${property.name} / ${building.name} / Unit ${unit.unitNumber} / ${room.name}`]);
      for (const asset of room.assets || []) assets.push([String(asset.id), `${asset.name} · ${asset.assetTag || asset.qrCode || ""}`]);
    }
  }
  return { properties, units, rooms, assets }[kind] || [];
}

export async function residentOptions() {
  const properties = await fetchTree();
  const lists = await Promise.all(properties.map((property) => api("GET", `/api/properties/residents?propertyId=${property.id}`).catch(() => ({ items: [] }))));
  return lists.flatMap((data, index) => data.items.map((resident) => [String(resident.id), `${resident.name} · ${resident.unitNumber} · ${properties[index].name}`]));
}

export async function leaseOptions() {
  const data = await api("GET", "/api/property/tenancy/leases?limit=100");
  return data.items.map((lease) => [String(lease.id), `${lease.leaseNumber} · ${lease.residentName} · Unit ${lease.unitNumber}`]);
}

export async function orgFilterConfig() {
  return { name: "organizationId", label: "Organization", value: "", options: await orgOptions(true) };
}

export function optionFilter(name, labelText, options, value = "") {
  return { name, label: labelText, value, options };
}

export function todayInput() {
  return new Date().toISOString().slice(0, 10);
}

export function localDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export function moneyText(value) {
  return value === null || value === undefined ? "—" : `UGX ${Number(value).toLocaleString("en-UG")}`;
}

export function statusCell(value, fallback = "") {
  return h("span", {}, badge(value), fallback ? h("small", { class: "muted block" }, fallback) : null);
}

export function sectionCard(title, body, actions = []) {
  return card(title, body.length ? body : [empty("No records yet.")], { actions });
}

export function resourceSection(config) {
  let table = null;
  const columns = config.columns;
  const runRefresh = () => table?.refresh();

  async function openForm(row) {
    const baseFields = typeof config.fields === "function" ? await config.fields(row) : config.fields;
    const fields = baseFields.filter(Boolean);
    formDialog(row ? `Edit ${config.singular || "record"}` : `Add ${config.singular || "record"}`, fields, async (values, close) => {
      let payload = { ...values };
      for (const field of fields) {
        if (field.type === "number" && payload[field.name] === "") payload[field.name] = null;
        if (field.type === "checkbox") payload[field.name] = Boolean(payload[field.name]);
        if (["propertyId", "unitId", "roomId", "assetId", "residentId", "vendorId", "amenityId", "leaseId", "checkpointId", "inspectionId", "inspectedBy", "ownerId", "meterId"].includes(field.name) && payload[field.name]) {
          payload[field.name] = Number(payload[field.name]);
        }
        if (field.name === "organizationId") payload[field.name] = Number(payload[field.name]);
      }
      if (config.transform) payload = config.transform(payload, row);
      if (row) await api("PATCH", `${config.endpoint}/${row.id}`, payload);
      else await api("POST", config.endpoint, payload);
      close();
      toast(row ? `${config.singular || "Record"} updated.` : `${config.singular || "Record"} saved.`);
      runRefresh();
    }, { wide: config.wide !== false });
  }

  table = dataTable({
    columns: [
      ...columns,
      { label: "", render: (row) => h("div", { class: "row-actions" },
        config.rowActions?.(row, runRefresh),
        config.canEdit !== false ? button("Edit", () => openForm(row), { kind: "small ghost" }) : null) },
    ],
    filters: config.filters || [],
    searchPlaceholder: config.searchPlaceholder || `Search ${(config.title || "records").toLowerCase()}`,
    defaultSort: config.defaultSort || null,
    load: (query) => api("GET", `${config.endpoint}?${query}`),
    emptyText: config.emptyText || "No records match these filters.",
  });

  const add = config.canCreate === false ? null : button(`Add ${config.singular || "record"}`, () => openForm(null), { kind: "primary small", iconName: "plus" });
  return { el: h("div", { class: "stack" }, add ? h("div", { class: "row-actions" }, add) : null, table.el), refresh: runRefresh };
}

export { api, badge, button, card, dataTable, empty, enumOptions, fmtDate, formDialog, h, label, pageHeader, toast };
