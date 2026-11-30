import { audit, getSetting } from "./db.js";
import { customerAdminIds, notifyUsers, staffIds } from "./notify.js";
import { deadlinesFor, findPolicy } from "./sla.js";
import { nowIso } from "./validate.js";

const PRIORITY_BY_SEVERITY = { minor: "normal", major: "high", critical: "urgent" };
const OPEN_STATUSES = ["new", "open", "in_progress", "pending_customer"];

function event(db, ticketId, from, to, note, actorId = null) {
  db.prepare("INSERT INTO ticket_events (ticket_id, actor_id, from_status, to_status, note, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    ticketId, actorId, from, to, note, nowIso(),
  );
}

function systemActor(db) {
  const row = db.prepare("SELECT id FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1").get();
  return row?.id ?? null;
}

function primaryTechnician(db, organizationId) {
  const row = db.prepare(`
    SELECT u.id FROM organization_technicians ot JOIN users u ON u.id = ot.user_id
    WHERE ot.organization_id = ? AND ot.assignment_role = 'primary' AND u.active = 1 LIMIT 1
  `).get(organizationId);
  return row?.id ?? null;
}

export function ticketForIncident(db, incident, { force = false } = {}) {
  if (!force && getSetting(db, "auto_ticket_from_incidents", "1") === "0") return null;
  const key = `incident:${incident.id}`;
  const existing = db.prepare(`
    SELECT id FROM tickets WHERE incident_id = ? OR source_key = ? ORDER BY id LIMIT 1
  `).get(incident.id, key);
  if (existing) return null;

  const org = db.prepare("SELECT * FROM organizations WHERE id = ?").get(incident.organization_id);
  const actorId = systemActor(db);
  if (!org || !actorId) return null;

  const priority = PRIORITY_BY_SEVERITY[incident.severity] || "normal";
  const category = incident.device_id || incident.monitor_id || incident.ble_sensor_id ? "availability" : "other";
  const policy = findPolicy(db, org.subscription_status === "active" ? org.plan_id : null, priority, category);
  const now = nowIso();
  const due = deadlinesFor(db, policy, now);
  const assignedTo = primaryTechnician(db, org.id);
  const bleSensor = incident.ble_sensor_id ? db.prepare("SELECT reference, name FROM ble_sensors WHERE id = ?").get(incident.ble_sensor_id) : null;
  const sourceDetail = bleSensor
    ? `Bluetooth sensor ${bleSensor.reference} (${bleSensor.name})`
    : incident.device_id ? `Device ID ${incident.device_id}`
      : incident.monitor_id ? `Monitor ID ${incident.monitor_id}` : "Manually reported";

  const info = db.prepare(`
    INSERT INTO tickets (
      organization_id, created_by, assigned_to, title, description, priority, category, impact, device_id, status,
      source, source_key, incident_id, alert_severity, sla_policy_id, response_due_at, resolution_due_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'single_user', ?, 'new', 'incident', ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    org.id,
    actorId,
    assignedTo,
    `Incident: ${String(incident.title).slice(0, 160)}`,
    [
      `OSVIA monitoring opened this ticket from incident ${incident.id}.`,
      `Severity: ${incident.severity}. Started: ${incident.started_at}. Source: ${sourceDetail}.`,
      incident.summary ? `Incident summary: ${String(incident.summary).slice(0, 2000)}` : "",
      "Verify the alert against the device or monitor before resolving the ticket.",
    ].filter(Boolean).join("\n").slice(0, 8000),
    priority,
    category,
    incident.device_id || null,
    key,
    incident.id,
    incident.severity,
    policy?.id ?? null,
    due.responseDue,
    due.resolutionDue,
    now,
    now,
  );
  const ticketId = Number(info.lastInsertRowid);
  const number = `OBC-${String(ticketId).padStart(6, "0")}`;
  db.prepare("UPDATE tickets SET number = ? WHERE id = ?").run(number, ticketId);
  event(db, ticketId, null, "new", `Opened automatically from incident ${incident.id}.`);
  audit(db, null, "ticket.auto_open", "ticket", ticketId, org.id, { incidentId: incident.id, severity: incident.severity, priority }, null);

  const recipients = [...staffIds(db), ...(assignedTo ? [assignedTo] : [])];
  if (incident.customer_visible) recipients.push(...customerAdminIds(db, org.id));
  notifyUsers(db, recipients, {
    title: `Ticket ${number} opened from an alert`,
    body: `${org.name}: ${incident.title}`,
    kind: "ticket",
    link: `tickets/${ticketId}`,
    marker: `auto-ticket:${ticketId}`,
  });
  return ticketId;
}

export function resolveIncidentTicket(db, incident, summary) {
  const tickets = db.prepare(`
    SELECT * FROM tickets WHERE incident_id = ? AND source = 'incident'
      AND status IN (${OPEN_STATUSES.map(() => "?").join(",")}) ORDER BY id
  `).all(incident.id, ...OPEN_STATUSES);
  const now = nowIso();
  for (const ticket of tickets) {
    db.prepare(`
      UPDATE tickets SET status = 'resolved', resolved_at = ?, resolution_summary = COALESCE(resolution_summary, ?), updated_at = ?, closed_at = NULL
      WHERE id = ?
    `).run(now, String(summary || "The monitoring alert recovered.").slice(0, 4000), now, ticket.id);
    event(db, ticket.id, ticket.status, "resolved", "Resolved automatically after the incident recovered.", null);
    audit(db, null, "ticket.auto_resolve", "ticket", ticket.id, ticket.organization_id, { incidentId: incident.id }, null);
    const recipients = [...staffIds(db), ...(ticket.assigned_to ? [ticket.assigned_to] : [])];
    if (incident.customer_visible) recipients.push(...customerAdminIds(db, ticket.organization_id));
    notifyUsers(db, recipients, {
      title: `Ticket ${ticket.number} resolved automatically`,
      body: `${incident.title}. ${summary || "The alert recovered."}`,
      kind: "ticket",
      link: `tickets/${ticket.id}`,
      marker: `auto-ticket-resolved:${ticket.id}`,
    });
  }
  return tickets.length;
}

export function openIncidentTicket(db, actor, incidentId) {
  const incident = db.prepare("SELECT * FROM incidents WHERE id = ?").get(incidentId);
  if (!incident) throw new Error("Incident not found.");
  if (incident.status !== "open") throw new Error("Resolved incidents cannot create a new ticket.");
  return ticketForIncident(db, incident, { force: true });
}
