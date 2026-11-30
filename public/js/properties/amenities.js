import { api, badge, clear, fmtDate, h } from "../core.js";
import {
  BOOKING_STATUSES, localDateTime, orgFilterConfig, resourceSection, sectionHeader, treeOptions,
} from "./shared.js";

export async function amenitiesSection(main, query) {
  clear(main, ...sectionHeader("Amenities & bookings", "Amenity register, capacity, opening hours, fees and conflict-checked bookings.", "amenities"), h("div", { class: "loading" }, "Loading amenities…"));
  try {
    const properties = await treeOptions("properties");
    const residents = [];
    for (const property of properties) {
      const data = await api("GET", `/api/properties/residents?propertyId=${property[0]}`).catch(() => ({ items: [] }));
      residents.push(...data.items.map((item) => [String(item.id), `${item.name} · Unit ${item.unitNumber}`]));
    }

    const amenities = resourceSection({
      title: "Amenities", singular: "amenity", endpoint: "/api/property/amenities",
      columns: [
        { label: "Amenity", sort: "name", key: "name" },
        { label: "Type", sort: "type", key: "type" },
        { label: "Property", sort: "property", key: "propertyName" },
        { label: "Capacity", key: "capacity" },
        { label: "Fee", render: (row) => `UGX ${row.feeUgx.toLocaleString("en-UG")}` },
        { label: "Hours", key: "openingHours" },
        { label: "Status", render: (row) => badge(row.active ? "active" : "cancelled") },
      ],
      filters: [
        await orgFilterConfig(),
        { name: "propertyId", label: "Property", value: query.get("propertyId") || "", options: [["", "All properties"], ...properties] },
      ],
      defaultSort: { key: "name", dir: "asc" },
      fields: [
        { name: "propertyId", label: "Property", type: "select", required: true, options: [["", "Choose property"], ...properties] },
        { name: "name", label: "Amenity name", required: true, max: 120 },
        { name: "type", label: "Type", required: true, max: 80, placeholder: "clubhouse, gym, hall, parking" },
        { name: "capacity", label: "Capacity", type: "number", min: 1, maxValue: 10000, value: 1 },
        { name: "openingHours", label: "Opening hours", max: 200 },
        { name: "feeUgx", label: "Fee (UGX)", type: "number", min: 0, value: 0 },
        { name: "rules", label: "Booking rules", type: "textarea", max: 2000, full: true },
        { name: "active", label: "Active", type: "checkbox", value: true },
      ],
      wide: true,
    });

    const bookings = resourceSection({
      title: "Bookings", singular: "booking", endpoint: "/api/property/amenities/bookings",
      columns: [
        { label: "Booking", sort: "title", key: "title" },
        { label: "Amenity", sort: "amenity", key: "amenityName" },
        { label: "Resident", key: "residentName" },
        { label: "When", sort: "starts", render: (row) => h("div", {}, fmtDate(row.startsAt), h("small", { class: "muted block" }, row.endsAt ? `to ${fmtDate(row.endsAt)}` : "")) },
        { label: "Fee", render: (row) => `UGX ${row.feeUgx.toLocaleString("en-UG")}` },
        { label: "Status", sort: "status", render: (row) => badge(row.status) },
      ],
      filters: [await orgFilterConfig(), { name: "status", label: "Status", value: "", options: [["", "All statuses"], ...BOOKING_STATUSES.map((value) => [value, value])] }],
      defaultSort: { key: "starts", dir: "desc" },
      fields: async (row) => {
        if (row) return [
          { name: "status", label: "Status", type: "select", required: true, options: BOOKING_STATUSES.map((value) => [value, value]) },
          { name: "notes", label: "Notes", type: "textarea", max: 2000, full: true },
        ];
        const list = await api("GET", "/api/property/amenities?limit=100");
        return [
          { name: "amenityId", label: "Amenity", type: "select", required: true, options: [["", "Choose amenity"], ...list.items.map((item) => [String(item.id), `${item.name} · ${item.propertyName}`])] },
          { name: "residentId", label: "Resident (optional)", type: "select", options: [["", "No resident linked"], ...residents] },
          { name: "title", label: "Booking title", required: true, max: 160 },
          { name: "startsAt", label: "Starts at", type: "datetime-local", required: true },
          { name: "endsAt", label: "Ends at", type: "datetime-local", required: true },
          { name: "status", label: "Status", type: "select", options: BOOKING_STATUSES.map((value) => [value, value]) },
          { name: "feeUgx", label: "Fee override (UGX)", type: "number", min: 0 },
          { name: "notes", label: "Notes", type: "textarea", max: 2000, full: true },
        ];
      },
      wide: true,
    });

    clear(main, ...sectionHeader("Amenities & bookings", "Amenity register, capacity, opening hours, fees and conflict-checked bookings.", "amenities"), amenities.el, h("h2", { class: "section-title" }, "Bookings"), bookings.el);
  } catch (error) {
    clear(main, ...sectionHeader("Amenities & bookings", "Amenity register, capacity, opening hours, fees and conflict-checked bookings.", "amenities"), h("div", { class: "banner bad" }, error.message));
  }
}
