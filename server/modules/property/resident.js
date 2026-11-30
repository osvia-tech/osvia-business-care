import { residentForActor } from "./common.js";

function mapWorkOrder(row) {
  return {
    reference: `WO-${String(row.id).padStart(6, "0")}`,
    ticketNumber: row.ticket_number || "",
    title: row.title,
    status: row.work_order_status || "open",
    priority: row.work_order_priority || "normal",
    dueDate: row.next_due,
    location: [row.property_name, row.building_name, row.floor_name, row.unit_number ? `Unit ${row.unit_number}` : "", row.room_name].filter(Boolean).join(" / "),
    assetName: row.asset_name || "",
    createdAt: row.created_at,
    overdue: Boolean(row.next_due && row.next_due < new Date().toISOString().slice(0, 10) && ["open", "in_progress", "on_hold"].includes(row.work_order_status)),
  };
}

function residentWorkOrders(ctx) {
  const resident = residentForActor(ctx.db, ctx.actor);
  const rows = ctx.db.prepare(`
    SELECT s.*, r.name AS room_name, un.unit_number, f.name AS floor_name, b.name AS building_name,
           p.name AS property_name, fa.name AS asset_name, t.number AS ticket_number
    FROM maintenance_schedules s
    LEFT JOIN property_rooms r ON r.id = s.property_room_id
    LEFT JOIN property_units un ON un.id = r.unit_id
    LEFT JOIN property_floors f ON f.id = un.floor_id
    LEFT JOIN property_buildings b ON b.id = f.building_id
    LEFT JOIN properties p ON p.id = b.property_id
    LEFT JOIN facility_assets fa ON fa.id = s.facility_asset_id
    LEFT JOIN tickets t ON t.id = s.source_ticket_id
    WHERE s.organization_id = ? AND s.work_order = 1 AND s.active = 1
      AND (s.property_room_id IN (SELECT id FROM property_rooms WHERE unit_id = ?)
           OR s.source_ticket_id IN (SELECT id FROM tickets WHERE organization_id = ? AND property_room_id IN (SELECT id FROM property_rooms WHERE unit_id = ?)))
    ORDER BY CASE s.work_order_status WHEN 'in_progress' THEN 0 WHEN 'on_hold' THEN 1 ELSE 2 END,
             CASE s.work_order_priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
             s.next_due ASC, s.id DESC
    LIMIT 100
  `).all(ctx.actor.organizationId, resident.unit_id, ctx.actor.organizationId, resident.unit_id);
  return { items: rows.map(mapWorkOrder), asOf: new Date().toISOString() };
}

export const routes = [
  ["GET", "/api/property/resident/work-orders", residentWorkOrders],
];
