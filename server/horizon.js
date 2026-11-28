import { isStaff } from "./auth.js";

const ACTIVE = "('new','open','in_progress','pending_customer')";
const DAY = 86400000;

export function comingFailures(events, now = Date.now(), { limit = 8, withinDays = 45, overdueCap = 4 } = {}) {
  const cutoff = now + withinDays * DAY;
  const valid = events
    .map((event) => ({ ...event, atMs: Date.parse(event.at) }))
    .filter((event) => event.at && !Number.isNaN(event.atMs));
  const overdue = valid.filter((event) => event.atMs < now).sort((a, b) => a.atMs - b.atMs).slice(0, overdueCap);
  const upcoming = valid.filter((event) => event.atMs >= now && event.atMs <= cutoff).sort((a, b) => a.atMs - b.atMs);
  return [...overdue, ...upcoming].sort((a, b) => a.atMs - b.atMs).slice(0, limit).map(({ atMs, ...event }) => ({ ...event, overdue: atMs < now }));
}

function endOfDay(date) {
  return `${date}T23:59:59.000Z`;
}

export function aheadFor(db, actor, now = Date.now()) {
  const events = [];
  const staff = isStaff(actor);
  const mine = actor.role === "customer_user";
  const ticketWhere = staff
    ? (actor.role === "admin" ? "1 = 1" : "(t.assigned_to = ? OR t.assigned_to IS NULL)")
    : (mine ? "t.organization_id = ? AND t.created_by = ?" : "t.organization_id = ?");
  const ticketArgs = staff ? (actor.role === "admin" ? [] : [actor.id]) : (mine ? [actor.organizationId, actor.id] : [actor.organizationId]);
  const deviceWhere = staff
    ? "d.archived_at IS NULL"
    : (mine ? "d.archived_at IS NULL AND d.organization_id = ? AND d.assigned_user_id = ?" : "d.archived_at IS NULL AND d.organization_id = ?");
  const deviceArgs = staff ? [] : (mine ? [actor.organizationId, actor.id] : [actor.organizationId]);

  const tickets = db.prepare(`
    SELECT t.id, t.number, t.title, t.response_due_at, t.resolution_due_at, t.first_response_at, t.sla_paused_at, o.name AS organization_name
    FROM tickets t JOIN organizations o ON o.id = t.organization_id
    WHERE t.status IN ${ACTIVE} AND ${ticketWhere}
  `).all(...ticketArgs);
  for (const ticket of tickets) {
    const detail = staff ? `${ticket.title} · ${ticket.organization_name}` : ticket.title;
    if (!ticket.first_response_at && ticket.response_due_at) events.push({ at: ticket.response_due_at, title: `Reply on ${ticket.number}`, detail, href: `#/tickets/${ticket.id}`, kind: "reply" });
    if (!ticket.sla_paused_at && ticket.resolution_due_at) events.push({ at: ticket.resolution_due_at, title: `Fix ${ticket.number}`, detail, href: `#/tickets/${ticket.id}`, kind: "fix" });
  }

  const devices = db.prepare(`
    SELECT d.id, d.name, d.warranty_expiry, o.name AS organization_name
    FROM devices d JOIN organizations o ON o.id = d.organization_id
    WHERE ${deviceWhere} AND d.warranty_expiry IS NOT NULL
  `).all(...deviceArgs);
  for (const device of devices) {
    events.push({ at: endOfDay(device.warranty_expiry), title: `${device.name} warranty`, detail: staff ? device.organization_name : "Warranty end", href: `#/devices/${device.id}`, kind: "warranty" });
  }

  const maintWhere = staff ? "s.active = 1" : "s.active = 1 AND s.organization_id = ?";
  const schedules = db.prepare(`
    SELECT s.title, s.next_due, o.name AS organization_name
    FROM maintenance_schedules s JOIN organizations o ON o.id = s.organization_id
    WHERE ${maintWhere}
  `).all(...(staff ? [] : [actor.organizationId]));
  for (const schedule of schedules) {
    events.push({ at: endOfDay(schedule.next_due), title: schedule.title, detail: staff ? `Maintenance · ${schedule.organization_name}` : "Planned maintenance", href: "#/maintenance", kind: "maintenance" });
  }

  if (actor.role === "admin" || actor.role === "customer_admin") {
    const invoiceWhere = actor.role === "admin" ? "i.status = 'issued'" : "i.status = 'issued' AND i.organization_id = ?";
    const invoices = db.prepare(`
      SELECT i.number, i.due_date, o.name AS organization_name
      FROM invoices i JOIN organizations o ON o.id = i.organization_id
      WHERE ${invoiceWhere}
    `).all(...(actor.role === "admin" ? [] : [actor.organizationId]));
    for (const invoice of invoices) {
      events.push({ at: endOfDay(invoice.due_date), title: `Invoice ${invoice.number}`, detail: actor.role === "admin" ? invoice.organization_name : "Payment due", href: "#/billing", kind: "invoice" });
    }
  }

  if (actor.role === "admin") {
    const organizations = db.prepare("SELECT id, name, renewal_date FROM organizations WHERE status = 'active' AND renewal_date IS NOT NULL").all();
    for (const organization of organizations) {
      events.push({ at: endOfDay(organization.renewal_date), title: `${organization.name} renewal`, detail: "Subscription renewal", href: `#/organizations/${organization.id}`, kind: "renewal" });
    }
  } else if (actor.role === "customer_admin") {
    const organization = db.prepare("SELECT name, renewal_date FROM organizations WHERE id = ?").get(actor.organizationId);
    if (organization?.renewal_date) events.push({ at: endOfDay(organization.renewal_date), title: "Plan renewal", detail: organization.name, href: "#/billing", kind: "renewal" });
  }

  return comingFailures(events, now);
}
