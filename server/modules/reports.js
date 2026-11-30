import { isStaff, scopeOrgId } from "../auth.js";
import { streamCsv } from "../csv.js";
import { audit } from "../db.js";
import { HttpError } from "../errors.js";
import { sendFile, startStream } from "../http.js";
import { buildPdf } from "../pdf.js";
import { addDays, nowIso, reportPeriod } from "../validate.js";
import { mustOrg } from "./organizations.js";

function access(actor, url) {
  if (actor.role === "customer_user") throw new HttpError(403, "Reports are available to your organization administrator.");
  if (!isStaff(actor)) return actor.organizationId;
  const requested = url.searchParams.get("organizationId");
  return requested ? scopeOrgId(actor, requested) : null;
}

function orgClause(alias, organizationId) {
  return organizationId ? { sql: `${alias}.organization_id = ?`, args: [organizationId] } : { sql: "1 = 1", args: [] };
}

function monthlyPeriod(url) {
  const month = url.searchParams.get("month");
  if (!month) return reportPeriod(url);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, "Enter a month as YYYY-MM.");
  const from = `${month}-01`;
  const to = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  return { from, to, fromIso: `${from}T00:00:00.000Z`, toIso: `${addDays(to, 1)}T00:00:00.000Z` };
}

function recommendations(report) {
  const items = [];
  if (report.maintenance.overdue) items.push({ severity: "high", title: "Clear overdue preventive maintenance", detail: `${report.maintenance.overdue} scheduled task(s) are past due. Complete or reschedule them to reduce avoidable failures.`, link: "maintenance" });
  if (report.devices.offline) items.push({ severity: "high", title: "Reconnect offline devices", detail: `${report.devices.offline} device(s) are currently offline. Confirm each one is expected to be offline or arrange a check.`, link: "devices" });
  if (report.incidents.open) items.push({ severity: "high", title: "Review open incidents", detail: `${report.incidents.open} incident(s) remain open, with ${report.incidents.downtimeMinutes} recorded downtime minutes in this period.`, link: "incidents" });
  if (report.tickets.openNow) items.push({ severity: "normal", title: "Work the unresolved ticket queue", detail: `${report.tickets.openNow} ticket(s) are still open. Review the oldest items first.`, link: "tickets" });
  if (report.devices.warrantyExpiringSoon) items.push({ severity: "normal", title: "Plan hardware refreshes", detail: `${report.devices.warrantyExpiringSoon} device(s) reach warranty expiry within 60 days. Review replacement or extension options.`, link: "devices" });
  if (report.tickets.responseSlaPercent !== null && report.tickets.responseSlaPercent < 95) items.push({ severity: "normal", title: "Improve first-response performance", detail: `First-response SLA was met on ${report.tickets.responseSlaPercent}% of measured tickets in this period.`, link: "reports" });
  if (report.monitoring.uptimePercent !== null && report.monitoring.uptimePercent < 99.5) items.push({ severity: "high", title: "Investigate monitored availability", detail: `Monitored uptime was ${report.monitoring.uptimePercent}% across ${report.monitoring.checks} checks.`, link: "monitoring" });
  if (!items.length) items.push({ severity: "ok", title: "No immediate actions from recorded evidence", detail: "No overdue maintenance, offline devices, open incidents or SLA concerns were recorded for this period.", link: "reports" });
  return items;
}

export function buildReport(db, actor, organizationId, period) {
  const { fromIso, toIso, from, to } = period;
  const t = orgClause("t", organizationId);
  const tickets = db.prepare(`
    SELECT
      COUNT(*) AS created,
      SUM(CASE WHEN t.resolved_at IS NOT NULL AND t.resolved_at < ? THEN 1 ELSE 0 END) AS resolved,
      SUM(CASE WHEN t.response_due_at IS NOT NULL THEN 1 ELSE 0 END) AS with_response_target,
      SUM(CASE WHEN t.response_due_at IS NOT NULL AND t.first_response_at IS NOT NULL AND t.first_response_at <= t.response_due_at THEN 1 ELSE 0 END) AS response_met,
      SUM(CASE WHEN t.resolution_due_at IS NOT NULL AND t.resolved_at IS NOT NULL THEN 1 ELSE 0 END) AS with_resolution_target,
      SUM(CASE WHEN t.resolution_due_at IS NOT NULL AND t.resolved_at IS NOT NULL AND t.resolution_breached = 0 THEN 1 ELSE 0 END) AS resolution_met,
      AVG(CASE WHEN t.first_response_at IS NOT NULL THEN (julianday(t.first_response_at) - julianday(t.created_at)) * 1440 END) AS avg_response_min,
      AVG(CASE WHEN t.resolved_at IS NOT NULL THEN (julianday(t.resolved_at) - julianday(t.created_at)) * 24 END) AS avg_resolution_hours
    FROM tickets t WHERE ${t.sql} AND t.created_at >= ? AND t.created_at < ?
  `).get(toIso, ...t.args, fromIso, toIso);
  const openNow = db.prepare(`SELECT COUNT(*) AS n FROM tickets t WHERE ${t.sql} AND t.status IN ('new','open','in_progress','pending_customer')`).get(...t.args).n;
  const byPriority = db.prepare(`SELECT t.priority AS key, COUNT(*) AS n FROM tickets t WHERE ${t.sql} AND t.created_at >= ? AND t.created_at < ? GROUP BY t.priority ORDER BY n DESC`).all(...t.args, fromIso, toIso);
  const byCategory = db.prepare(`SELECT t.category AS key, COUNT(*) AS n FROM tickets t WHERE ${t.sql} AND t.created_at >= ? AND t.created_at < ? GROUP BY t.category ORDER BY n DESC`).all(...t.args, fromIso, toIso);

  const d = orgClause("d", organizationId);
  const devices = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN reachability = 'online' THEN 1 ELSE 0 END) AS online,
      SUM(CASE WHEN reachability = 'offline' THEN 1 ELSE 0 END) AS offline,
      SUM(CASE WHEN reachability = 'unknown' THEN 1 ELSE 0 END) AS unknown,
      SUM(CASE WHEN warranty_expiry IS NOT NULL AND warranty_expiry <= date('now', '+60 days') THEN 1 ELSE 0 END) AS warranty_soon,
      SUM(CASE WHEN consent_at IS NOT NULL THEN 1 ELSE 0 END) AS consented
    FROM devices d WHERE ${d.sql} AND d.archived_at IS NULL
  `).get(...d.args);

  const i = orgClause("i", organizationId);
  const customerOnly = isStaff(actor) ? "" : "AND i.customer_visible = 1";
  const incidents = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN i.status = 'open' THEN 1 ELSE 0 END) AS open,
      SUM((julianday(MIN(COALESCE(i.resolved_at, ?), ?)) - julianday(MAX(i.started_at, ?))) * 1440) AS downtime_min
    FROM incidents i WHERE ${i.sql} ${customerOnly} AND i.started_at < ? AND COALESCE(i.resolved_at, ?) > ?
  `).get(nowIso(), toIso, fromIso, ...i.args, toIso, nowIso(), fromIso);

  const m = orgClause("m", organizationId);
  const monitors = db.prepare(`
    SELECT COUNT(c.id) AS checks, SUM(c.ok) AS up, AVG(CASE WHEN c.ok = 1 THEN c.response_ms END) AS avg_ms
    FROM monitor_checks c JOIN monitors m ON m.id = c.monitor_id
    WHERE ${m.sql} ${isStaff(actor) ? "" : "AND m.customer_visible = 1"} AND c.checked_at >= ? AND c.checked_at < ?
  `).get(...m.args, fromIso, toIso);

  const r = orgClause("r", organizationId);
  const maintenance = db.prepare(`SELECT COUNT(*) AS done, COALESCE(SUM(minutes_spent), 0) AS minutes FROM maintenance_records r WHERE ${r.sql} AND r.performed_at BETWEEN ? AND ?`).get(...r.args, from, to);
  const overdueRows = db.prepare(`SELECT r.id, r.title, r.next_due FROM maintenance_schedules r WHERE ${r.sql} AND r.active = 1 AND r.next_due < date('now') ORDER BY r.next_due LIMIT 20`).all(...r.args);
  const overdueMaintenance = overdueRows.length;

  const s = orgClause("d", organizationId);
  const statusEvents = db.prepare(`
    SELECT COUNT(*) AS changes,
      SUM(CASE WHEN e.status = 'offline' THEN 1 ELSE 0 END) AS went_offline,
      SUM(CASE WHEN e.status = 'online' THEN 1 ELSE 0 END) AS came_online
    FROM device_status_events e JOIN devices d ON d.id = e.device_id
    WHERE ${s.sql} AND e.created_at >= ? AND e.created_at < ?
  `).get(...s.args, fromIso, toIso);

  const openTickets = db.prepare(`
    SELECT t.id, t.number, t.title, t.priority, t.status FROM tickets t
    WHERE ${t.sql} AND t.status IN ('new','open','in_progress','pending_customer') ORDER BY t.id LIMIT 20
  `).all(...t.args);
  const openIncidents = db.prepare(`
    SELECT i.id, i.title, i.severity, i.started_at FROM incidents i
    WHERE ${i.sql} ${customerOnly} AND i.status = 'open' AND i.started_at < ? ORDER BY i.id LIMIT 20
  `).all(...i.args, toIso);

  const report = {
    period: { from, to },
    organization: organizationId ? mustOrg(db, organizationId).name : "All organizations",
    generatedAt: nowIso(),
    tickets: {
      created: tickets.created,
      resolved: tickets.resolved || 0,
      openNow,
      responseSlaPercent: tickets.with_response_target ? Math.round((tickets.response_met / tickets.with_response_target) * 1000) / 10 : null,
      resolutionSlaPercent: tickets.with_resolution_target ? Math.round((tickets.resolution_met / tickets.with_resolution_target) * 1000) / 10 : null,
      avgFirstResponseMinutes: tickets.avg_response_min === null ? null : Math.round(tickets.avg_response_min),
      avgResolutionHours: tickets.avg_resolution_hours === null ? null : Math.round(tickets.avg_resolution_hours * 10) / 10,
      byPriority,
      byCategory,
    },
    devices: { total: devices.total, online: devices.online || 0, offline: devices.offline || 0, unknown: devices.unknown || 0, warrantyExpiringSoon: devices.warranty_soon || 0, consented: devices.consented || 0 },
    deviceAvailability: {
      statusChanges: statusEvents.changes || 0,
      wentOffline: statusEvents.went_offline || 0,
      cameOnline: statusEvents.came_online || 0,
      monitorUptimePercent: monitors.checks ? Math.round((monitors.up / monitors.checks) * 10000) / 100 : null,
    },
    incidents: { total: incidents.total, open: incidents.open || 0, downtimeMinutes: Math.round(incidents.downtime_min || 0) },
    monitoring: { checks: monitors.checks, uptimePercent: monitors.checks ? Math.round((monitors.up / monitors.checks) * 10000) / 100 : null, avgResponseMs: monitors.avg_ms ? Math.round(monitors.avg_ms) : null },
    maintenance: { completed: maintenance.done, overdue: overdueMaintenance, ...(isStaff(actor) ? { minutes: maintenance.minutes } : {}) },
    unresolved: { tickets: openTickets, incidents: openIncidents, maintenance: overdueRows },
  };
  report.recommendations = recommendations(report);

  if (actor.role === "admin" || actor.role === "customer_admin") {
    const inv = orgClause("v", organizationId);
    const billing = db.prepare(`
      SELECT
        (SELECT COALESCE(SUM(amount), 0) FROM invoices v WHERE ${inv.sql} AND v.status != 'void' AND v.issued_at >= ? AND v.issued_at < ?) AS invoiced,
        (SELECT COALESCE(SUM(amount_ugx), 0) FROM payments v WHERE ${inv.sql} AND v.status = 'verified' AND v.confirmed_at >= ? AND v.confirmed_at < ?) AS collected,
        (SELECT COUNT(*) FROM payments v WHERE ${inv.sql} AND v.status = 'pending') AS pending,
        (SELECT COUNT(*) FROM invoices v WHERE ${inv.sql} AND v.status = 'issued' AND v.due_date < date('now')) AS overdue
    `).get(...inv.args, fromIso, toIso, ...inv.args, fromIso, toIso, ...inv.args, ...inv.args);
    const chargeScope = orgClause("c", organizationId);
    const property = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN c.status = 'issued' THEN c.amount_ugx ELSE 0 END), 0) AS due,
        COALESCE(SUM(CASE WHEN c.status = 'paid' THEN c.amount_ugx ELSE 0 END), 0) AS paid
      FROM property_charges c WHERE ${chargeScope.sql}
    `).get(...chargeScope.args);
    report.billing = {
      invoiced: billing.invoiced, collected: billing.collected,
      pendingPayments: billing.pending, overdueInvoices: billing.overdue,
      propertyChargesDue: property.due, propertyChargesPaid: property.paid,
      currency: "UGX",
    };
  }

  if (isStaff(actor)) {
    report.technicians = db.prepare(`
      SELECT u.id, u.name,
        (SELECT COUNT(*) FROM tickets t WHERE t.assigned_to = u.id AND t.resolved_at >= ? AND t.resolved_at < ? ${organizationId ? "AND t.organization_id = ?" : ""}) AS resolved,
        (SELECT COUNT(*) FROM tickets t WHERE t.assigned_to = u.id AND t.status IN ('new','open','in_progress','pending_customer') ${organizationId ? "AND t.organization_id = ?" : ""}) AS open,
        (SELECT COALESCE(SUM(n.minutes_spent), 0) FROM ticket_notes n JOIN tickets t ON t.id = n.ticket_id WHERE n.author_id = u.id AND n.created_at >= ? AND n.created_at < ? ${organizationId ? "AND t.organization_id = ?" : ""}) AS minutes
      FROM users u WHERE u.role IN ('admin', 'technician') AND u.active = 1 ORDER BY u.name
    `).all(...[fromIso, toIso, ...(organizationId ? [organizationId] : []), ...(organizationId ? [organizationId] : []), fromIso, toIso, ...(organizationId ? [organizationId] : [])]);
  }
  return report;
}

function summary({ db, actor, url }) {
  const organizationId = access(actor, url);
  return buildReport(db, actor, organizationId, reportPeriod(url));
}

function monthly({ db, actor, url }) {
  const organizationId = access(actor, url);
  return buildReport(db, actor, organizationId, monthlyPeriod(url));
}

const pct = (v) => (v === null ? "no data" : `${v}%`);

function reportRows(report) {
  return [
    `Organization: ${report.organization}`,
    `Period: ${report.period.from} to ${report.period.to}`,
    `Generated: ${report.generatedAt.slice(0, 16).replace("T", " ")} UTC`,
    "",
    { heading: "Support tickets" },
    `Created: ${report.tickets.created}    Resolved: ${report.tickets.resolved}    Open now: ${report.tickets.openNow}`,
    `First-response SLA met: ${pct(report.tickets.responseSlaPercent)}    Resolution SLA met: ${pct(report.tickets.resolutionSlaPercent)}`,
    `Average first response: ${report.tickets.avgFirstResponseMinutes ?? "no data"} min    Average resolution: ${report.tickets.avgResolutionHours ?? "no data"} h`,
    `By priority: ${report.tickets.byPriority.map((p) => `${p.key} ${p.n}`).join(", ") || "none"}`,
    `By category: ${report.tickets.byCategory.map((p) => `${p.key.replaceAll("_", " ")} ${p.n}`).join(", ") || "none"}`,
    "",
    { heading: "Devices (current)" },
    `Registered: ${report.devices.total}    Online: ${report.devices.online}    Offline: ${report.devices.offline}    Unknown: ${report.devices.unknown}`,
    `Warranty ending within 60 days: ${report.devices.warrantyExpiringSoon}    Remote-support consent: ${report.devices.consented}`,
    "",
    { heading: "Device availability" },
    `Current: online ${report.devices.online}, offline ${report.devices.offline}, unknown ${report.devices.unknown} of ${report.devices.total}`,
    `Recorded status changes: ${report.deviceAvailability.statusChanges} (offline ${report.deviceAvailability.wentOffline}, online ${report.deviceAvailability.cameOnline})`,
    `Monitor checks: ${report.monitoring.checks}    Uptime: ${pct(report.monitoring.uptimePercent)}    Average response: ${report.monitoring.avgResponseMs ?? "no data"} ms`,
    `Incidents: ${report.incidents.total}    Still open: ${report.incidents.open}    Downtime: ${report.incidents.downtimeMinutes} min`,
    "",
    { heading: "Preventive maintenance" },
    `Tasks completed: ${report.maintenance.completed}    Overdue now: ${report.maintenance.overdue}`,
    "",
    { heading: "Unresolved issues" },
    `Open tickets: ${report.unresolved.tickets.length}    Open incidents: ${report.unresolved.incidents.length}    Overdue tasks: ${report.unresolved.maintenance.length}`,
    ...report.unresolved.tickets.slice(0, 5).map((ticket) => `${ticket.number}: ${ticket.title} (${ticket.priority}, ${ticket.status})`),
    ...report.unresolved.incidents.slice(0, 5).map((incident) => `Incident #${incident.id}: ${incident.title} (${incident.severity})`),
    ...report.unresolved.maintenance.slice(0, 5).map((task) => `Maintenance: ${task.title} (due ${task.next_due})`),
    "",
    { heading: "Recommendations" },
    ...report.recommendations.map((item) => `${item.severity.toUpperCase()}: ${item.title}. ${item.detail}`),
    "Rule-based suggestions derived only from the recorded evidence above.",
  ];
  if (report.billing) {
    rows.push("", { heading: "Billing (UGX)" }, `Invoiced: ${report.billing.invoiced.toLocaleString("en-US")}    Verified payments: ${report.billing.collected.toLocaleString("en-US")}`, `Payments awaiting verification: ${report.billing.pendingPayments}    Overdue invoices: ${report.billing.overdueInvoices}`, `Property charges due: ${report.billing.propertyChargesDue.toLocaleString("en-US")}    Property charges paid: ${report.billing.propertyChargesPaid.toLocaleString("en-US")}`);
  }
  if (report.technicians) {
    rows.push("", { heading: "Technician workload" }, ...report.technicians.map((tech) => `${tech.name}: resolved ${tech.resolved}, open ${tech.open}, logged ${Math.round(tech.minutes / 6) / 10} h`));
  }
  return rows;
}

function pdf({ db, actor, url, res }) {
  const organizationId = access(actor, url);
  const report = buildReport(db, actor, organizationId, reportPeriod(url));
  audit(db, actor.id, "report.pdf", "report", null, organizationId, report.period, actor.ip);
  sendFile(res, { body: buildPdf("Service report", reportRows(report)), type: "application/pdf", filename: `osvia-report-${report.period.from}-${report.period.to}.pdf` });
}

function monthlyPdf({ db, actor, url, res }) {
  const organizationId = access(actor, url);
  const report = buildReport(db, actor, organizationId, monthlyPeriod(url));
  audit(db, actor.id, "report.monthly_pdf", "report", null, organizationId, report.period, actor.ip);
  sendFile(res, { body: buildPdf("Monthly customer report", reportRows(report)), type: "application/pdf", filename: `osvia-monthly-report-${report.period.from}-${report.period.to}.pdf` });
}

function ticketsCsv({ db, actor, url, res }) {
  const organizationId = access(actor, url);
  const { fromIso, toIso, from, to } = reportPeriod(url);
  const t = orgClause("t", organizationId);
  audit(db, actor.id, "report.csv", "report", null, organizationId, { from, to }, actor.ip);
  startStream(res, { type: "text/csv; charset=utf-8", filename: `osvia-tickets-${from}-${to}.csv` });
  streamCsv(
    res,
    ["Number", "Organization", "Subject", "Category", "Priority", "Status", "Created", "First response", "Response due", "Resolved", "Response breached", "Resolution breached", "Assignee"],
    (limit, offset) => db.prepare(`
      SELECT t.*, o.name AS organization_name, u.name AS assignee FROM tickets t JOIN organizations o ON o.id = t.organization_id LEFT JOIN users u ON u.id = t.assigned_to
      WHERE ${t.sql} AND t.created_at >= ? AND t.created_at < ? ORDER BY t.id LIMIT ? OFFSET ?
    `).all(...t.args, fromIso, toIso, limit, offset),
    (row) => [row.number, row.organization_name, row.title, row.category, row.priority, row.status, row.created_at, row.first_response_at, row.response_due_at, row.resolved_at, row.response_breached ? "yes" : "no", row.resolution_breached ? "yes" : "no", isStaff(actor) ? row.assignee : (row.assignee ? "OSVIA technician" : "")],
  );
}

export const routes = [
  ["GET", "/api/reports/summary", summary],
  ["GET", "/api/reports/summary.pdf", pdf],
  ["GET", "/api/reports/monthly", monthly],
  ["GET", "/api/reports/monthly.pdf", monthlyPdf],
  ["GET", "/api/reports/tickets.csv", ticketsCsv],
];
