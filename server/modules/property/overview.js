import { orgFilter, requirePropertyStaff, today } from "./common.js";

function count(ctx, sql, column, args = []) {
  const filter = orgFilter(ctx.actor, ctx.url, column);
  return ctx.db.prepare(`SELECT COUNT(*) AS n ${sql} ${/WHERE/i.test(sql) ? "AND" : "WHERE"} ${filter.sql}`).get(...args, ...filter.args).n;
}

function rows(ctx, sql, column, args = []) {
  const filter = orgFilter(ctx.actor, ctx.url, column);
  const scoped = /\bORDER BY\b/i.test(sql)
    ? sql.replace(/\bORDER BY\b/i, `AND ${filter.sql} ORDER BY`)
    : `${sql} ${/WHERE/i.test(sql) ? "AND" : "WHERE"} ${filter.sql}`;
  return ctx.db.prepare(scoped).all(...args, ...filter.args);
}

function propertySummary(ctx) {
  requirePropertyStaff(ctx.actor);
  const day = today();
  const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const counts = {
    properties: count(ctx, "FROM properties", "organization_id"),
    buildings: count(ctx, "FROM property_buildings WHERE active = 1", "organization_id"),
    units: count(ctx, "FROM property_units WHERE active = 1", "organization_id"),
    rooms: count(ctx, "FROM property_rooms WHERE active = 1", "organization_id"),
    facilityAssets: count(ctx, "FROM facility_assets WHERE active = 1", "organization_id"),
    activeResidents: count(ctx, "FROM property_residents WHERE status = 'active'", "organization_id"),
    activeLeases: count(ctx, "FROM leases WHERE status = 'active'", "organization_id"),
    openWorkOrders: count(ctx, "FROM maintenance_schedules WHERE work_order = 1 AND active = 1 AND work_order_status IN ('open','in_progress','on_hold')", "organization_id"),
    inspectionsDue: count(ctx, `FROM inspections WHERE status IN ('scheduled','in_progress','overdue') AND due_date <= ?`, "organization_id", [soon]),
    openFindings: count(ctx, "FROM inspection_findings WHERE status IN ('open','in_progress')", "organization_id"),
    activeVisitorPasses: count(ctx, "FROM visitor_passes WHERE status IN ('planned','active') AND valid_until >= ?", "organization_id", [day]),
    upcomingBookings: count(ctx, "FROM amenity_bookings WHERE status IN ('requested','confirmed') AND starts_at >= ?", "organization_id", [new Date().toISOString()]),
    expiringDocuments: count(ctx, "FROM property_documents WHERE expires_at BETWEEN ? AND ?", "organization_id", [day, soon]),
    overdueCharges: count(ctx, "FROM property_charges WHERE status = 'issued' AND due_date < ?", "organization_id", [day]),
  };
  const attention = {
    workOrders: rows(ctx, `SELECT s.id, s.title, s.work_order_status AS status, s.work_order_priority AS priority,
      s.next_due AS dueDate, p.name AS propertyName, r.name AS roomName, un.unit_number AS unitNumber
      FROM maintenance_schedules s
      LEFT JOIN property_rooms r ON r.id = s.property_room_id
      LEFT JOIN property_units un ON un.id = r.unit_id
      LEFT JOIN property_floors f ON f.id = un.floor_id
      LEFT JOIN property_buildings b ON b.id = f.building_id
      LEFT JOIN properties p ON p.id = b.property_id
      WHERE s.work_order = 1 AND s.active = 1 AND s.work_order_status IN ('open','in_progress','on_hold') AND s.next_due < ?
      ORDER BY s.next_due ASC LIMIT 8`, "s.organization_id", [day])
      .map((row) => ({ reference: `WO-${String(row.id).padStart(6, "0")}`, title: row.title, status: row.status, priority: row.priority, dueDate: row.dueDate, location: [row.propertyName, row.unitNumber ? `Unit ${row.unitNumber}` : "", row.roomName].filter(Boolean).join(" / ") })),
    inspections: rows(ctx, `SELECT i.title, i.due_date AS dueDate, i.status, p.name AS propertyName
      FROM inspections i LEFT JOIN properties p ON p.id = i.property_id
      WHERE i.status IN ('scheduled','in_progress','overdue') AND i.due_date <= ?
      ORDER BY i.due_date ASC LIMIT 8`, "i.organization_id", [soon])
      .map((row) => ({ title: row.title, dueDate: row.dueDate, status: row.status, propertyName: row.propertyName || "" })),
    findings: rows(ctx, `SELECT f.title, f.severity, f.due_date AS dueDate, p.name AS propertyName
      FROM inspection_findings f JOIN inspections i ON i.id = f.inspection_id
      LEFT JOIN properties p ON p.id = i.property_id
      WHERE f.status IN ('open','in_progress') ORDER BY CASE f.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, f.due_date ASC LIMIT 8`, "f.organization_id")
      .map((row) => ({ title: row.title, severity: row.severity, dueDate: row.dueDate || "", propertyName: row.propertyName || "" })),
    documents: rows(ctx, `SELECT d.title, d.expires_at AS expiresAt, p.name AS propertyName
      FROM property_documents d LEFT JOIN properties p ON p.id = d.property_id
      WHERE d.expires_at BETWEEN ? AND ? ORDER BY d.expires_at ASC LIMIT 8`, "d.organization_id", [day, soon])
      .map((row) => ({ title: row.title, expiresAt: row.expiresAt, propertyName: row.propertyName || "" })),
    charges: rows(ctx, `SELECT c.reference, c.amount_ugx AS amountUgx, c.due_date AS dueDate, p.name AS propertyName
      FROM property_charges c LEFT JOIN properties p ON p.id = c.property_id
      WHERE c.status = 'issued' AND c.due_date < ? ORDER BY c.due_date ASC LIMIT 8`, "c.organization_id", [day])
      .map((row) => ({ reference: row.reference || "Charge", amountUgx: row.amountUgx, dueDate: row.dueDate, propertyName: row.propertyName || "" })),
  };
  return { asOf: new Date().toISOString(), counts, attention };
}

export const routes = [
  ["GET", "/api/properties/summary", propertySummary],
];
