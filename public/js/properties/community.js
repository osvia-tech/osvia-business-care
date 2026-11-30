import { api, button, card, clear, empty, errorBox, fmtDate, formDialog, h, label, pageHeader, staffOptions, toast } from "../core.js";
import { fetchTree, tabs } from "./shared.js";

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

export { communityPage as communitySection };
