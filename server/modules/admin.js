import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isStaff, rateLimit, requireRole, requireStaff, staffMfaRequired } from "../auth.js";
import { backupDatabase, pruneBackups } from "../backup.js";
import { streamCsv } from "../csv.js";
import { audit, schemaVersion } from "../db.js";
import { HttpError } from "../errors.js";
import { startStream } from "../http.js";
import { mapLocation } from "../location.js";
import { checkHealth, meshConfigured, syncDevices } from "../meshcentral.js";
import { meshIncidents, monitorFreshness } from "../monitoring.js";
import { smtpConfigured } from "../notify.js";
import { getOpenAIConfig, requestOpenAI } from "../openai.js";
import { sealSecret } from "../security.js";
import { assertEmail, assertInt, assertText, likePattern, nowIso, optionalText, pageParams, todayUtc } from "../validate.js";
import { aheadFor } from "../horizon.js";
import { checkHost, normalizeCheckHost } from "../troubleshoot.js";
import { CUSTOMER_HIDDEN_PREFIXES, mapEvent } from "./history.js";

const ACTIVE = "('new','open','in_progress','pending_customer')";

function deviceCounts(db, where, args) {
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN reachability = 'online' THEN 1 ELSE 0 END) AS online,
      SUM(CASE WHEN reachability = 'offline' THEN 1 ELSE 0 END) AS offline,
      SUM(CASE WHEN reachability = 'unknown' THEN 1 ELSE 0 END) AS unknown,
      SUM(CASE WHEN last_lat IS NOT NULL THEN 1 ELSE 0 END) AS on_map,
      SUM(CASE WHEN mesh_node_id IS NOT NULL AND consent_at IS NOT NULL THEN 1 ELSE 0 END) AS remote_ready
    FROM devices WHERE archived_at IS NULL AND ${where}
  `).get(...args);
  return { total: row.total || 0, online: row.online || 0, offline: row.offline || 0, unknown: row.unknown || 0, onMap: row.on_map || 0, remoteReady: row.remote_ready || 0 };
}

function mapLiveDevice(row) {
  return {
    id: row.id,
    name: row.name,
    organizationId: row.organization_id,
    organizationName: row.organization_name || "",
    reachability: row.reachability,
    lastChecked: row.last_checked,
    lastConnection: row.last_connection,
    assignedUserName: row.assigned_user_name || "",
    source: row.source,
    hasLocation: row.last_lat != null,
    consentAt: row.consent_at,
    agentLinked: Boolean(row.agent_linked),
  };
}

function mapPins(db, where, args, limit = 20) {
  return db.prepare(`
    SELECT d.id, d.name, d.reachability, d.last_lat, d.last_lng, d.last_location_at, d.last_location_source, d.last_location_label, d.last_location_accuracy,
           o.name AS organization_name
    FROM devices d JOIN organizations o ON o.id = d.organization_id
    WHERE d.archived_at IS NULL AND d.last_lat IS NOT NULL AND ${where}
    ORDER BY d.last_location_at DESC, d.name LIMIT ?
  `).all(...args, limit).map((row) => ({
    id: row.id,
    name: row.name,
    organizationName: row.organization_name,
    reachability: row.reachability,
    location: mapLocation(row),
  }));
}

function liveDevices(db, where, args, limit = 24) {
  return db.prepare(`
    SELECT d.id, d.name, d.organization_id, d.reachability, d.last_checked, d.last_connection, d.source, d.last_lat,
           d.consent_at, d.mesh_node_id IS NOT NULL AS agent_linked,
           o.name AS organization_name, u.name AS assigned_user_name
    FROM devices d JOIN organizations o ON o.id = d.organization_id LEFT JOIN users u ON u.id = d.assigned_user_id
    WHERE d.archived_at IS NULL AND ${where}
    ORDER BY CASE d.reachability WHEN 'offline' THEN 0 WHEN 'unknown' THEN 1 ELSE 2 END, d.last_checked DESC, d.name
    LIMIT ?
  `).all(...args, limit).map(mapLiveDevice);
}

function statusChanges(db, where, args, limit = 8) {
  return db.prepare(`
    SELECT e.status, e.previous_status, e.source, e.created_at, d.id AS device_id, d.name AS device_name, o.name AS organization_name
    FROM device_status_events e JOIN devices d ON d.id = e.device_id JOIN organizations o ON o.id = d.organization_id
    WHERE ${where} ORDER BY e.id DESC LIMIT ?
  `).all(...args, limit).map((e) => ({
    status: e.status,
    previousStatus: e.previous_status,
    source: e.source,
    at: e.created_at,
    deviceId: e.device_id,
    deviceName: e.device_name,
    organizationName: e.organization_name,
  }));
}

function liveMonitors(db, where, args) {
  return db.prepare(`
    SELECT m.id, m.name, m.status, m.last_checked_at, m.last_response_ms, m.interval_seconds, m.active, m.customer_visible
    FROM monitors m WHERE ${where} ORDER BY CASE m.status WHEN 'down' THEN 0 WHEN 'unknown' THEN 1 ELSE 2 END, m.name LIMIT 20
  `).all(...args).map((m) => ({
    id: m.id,
    name: m.name,
    status: monitorFreshness(m),
    lastCheckedAt: m.last_checked_at,
    lastResponseMs: m.last_response_ms,
    uptimePercent: (() => {
      const since = new Date(Date.now() - 86400000).toISOString();
      const row = db.prepare("SELECT COUNT(*) AS total, SUM(ok) AS up FROM monitor_checks WHERE monitor_id = ? AND checked_at >= ?").get(m.id, since);
      return row.total ? Math.round((row.up / row.total) * 10000) / 100 : null;
    })(),
  }));
}

function recentTickets(db, where, args) {
  return db.prepare(`
    SELECT t.id, t.number, t.title, t.status, t.priority, t.created_at, t.response_due_at, t.response_breached, t.resolution_breached, o.name AS organization_name
    FROM tickets t JOIN organizations o ON o.id = t.organization_id WHERE ${where} ORDER BY t.updated_at DESC LIMIT 6
  `).all(...args).map((t) => ({ id: t.id, number: t.number, title: t.title, status: t.status, priority: t.priority, createdAt: t.created_at, responseDueAt: t.response_due_at, breached: Boolean(t.response_breached || t.resolution_breached), organizationName: t.organization_name }));
}

function health(db) {
  const rows = db.prepare("SELECT * FROM integration_health ORDER BY name").all();
  const map = Object.fromEntries(rows.map((r) => [r.name, { status: r.status, detail: r.detail || "", checkedAt: r.checked_at }]));
  for (const [name, maxAgeMinutes] of [["monitor_runner", 10], ["device_runner", 2], ["meshcentral", 30], ["scheduler", 10]]) {
    const item = map[name];
    if (!item || item.status !== "ok") continue;
    const age = Date.now() - Date.parse(item.checkedAt);
    if (!Number.isFinite(age) || age < -2 * 60000 || age > maxAgeMinutes * 60000) {
      item.status = "stale";
      item.detail = `No trustworthy recent update (${item.checkedAt || "unknown time"}). ${item.detail}`;
    }
  }
  if (!map.meshcentral) map.meshcentral = { status: meshConfigured() ? "unknown" : "not_configured", detail: meshConfigured() ? "Not checked yet." : "MeshCentral is not configured.", checkedAt: null };
  if (!map.smtp) map.smtp = { status: smtpConfigured() ? "unknown" : "not_configured", detail: smtpConfigured() ? "No email sent yet." : "SMTP is not configured; email notifications are skipped.", checkedAt: null };
  return map;
}

function ticketTrend(db, scope, args) {
  const days = 14;
  const start = new Date(Date.now() + 3 * 3600000 - (days - 1) * 86400000).toISOString().slice(0, 10);
  const count = (column) => Object.fromEntries(db.prepare(`
    SELECT date(${column}, '+3 hours') AS day, COUNT(*) AS n FROM tickets t
    WHERE ${column} IS NOT NULL AND date(${column}, '+3 hours') >= ? AND ${scope} GROUP BY day
  `).all(start, ...args).map((r) => [r.day, r.n]));
  const opened = count("t.created_at");
  const resolved = count("t.resolved_at");
  return Array.from({ length: days }, (_, i) => {
    const day = new Date(Date.parse(`${start}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10);
    return { day, opened: opened[day] || 0, resolved: resolved[day] || 0 };
  });
}

function dashboard({ db, actor }) {
  const today = todayUtc();
  const soon = new Date(Date.now() + 2 * 3600000).toISOString();
  if (isStaff(actor)) {
    const ticketScope = actor.role === "admin" ? "1 = 1" : "(t.assigned_to = ? OR t.assigned_to IS NULL)";
    const ticketArgs = actor.role === "admin" ? [] : [actor.id];
    const tickets = db.prepare(`
      SELECT
        SUM(CASE WHEN t.status IN ${ACTIVE} THEN 1 ELSE 0 END) AS open,
        SUM(CASE WHEN t.status IN ${ACTIVE} AND t.assigned_to IS NULL THEN 1 ELSE 0 END) AS unassigned,
        SUM(CASE WHEN t.status IN ${ACTIVE} AND t.assigned_to = ? THEN 1 ELSE 0 END) AS mine,
        SUM(CASE WHEN t.status IN ${ACTIVE} AND (t.response_breached = 1 OR t.resolution_breached = 1) THEN 1 ELSE 0 END) AS breached,
        SUM(CASE WHEN t.status IN ${ACTIVE} AND t.first_response_at IS NULL AND t.response_due_at IS NOT NULL AND t.response_due_at <= ? AND t.response_due_at > ? THEN 1 ELSE 0 END) AS due_soon,
        SUM(CASE WHEN t.status IN ${ACTIVE} AND t.priority = 'urgent' THEN 1 ELSE 0 END) AS urgent
      FROM tickets t WHERE ${ticketScope}
    `).get(actor.id, soon, nowIso(), ...ticketArgs);
    const monitors = db.prepare("SELECT * FROM monitors WHERE active = 1").all();
    const freshness = monitors.map((m) => monitorFreshness(m));
    const data = {
      role: actor.role,
      tickets: { open: tickets.open || 0, unassigned: tickets.unassigned || 0, mine: tickets.mine || 0, breached: tickets.breached || 0, dueSoon: tickets.due_soon || 0, urgent: tickets.urgent || 0 },
      devices: deviceCounts(db, "1 = 1", []),
      incidentsOpen: db.prepare("SELECT COUNT(*) AS n FROM incidents WHERE status = 'open'").get().n,
      monitors: { total: monitors.length, down: freshness.filter((s) => s === "down").length, stale: freshness.filter((s) => s === "stale").length, unknown: freshness.filter((s) => s === "unknown").length },
      maintenanceOverdue: db.prepare("SELECT COUNT(*) AS n FROM maintenance_schedules WHERE active = 1 AND next_due < ?").get(today).n,
      maintenanceDueWeek: db.prepare("SELECT COUNT(*) AS n FROM maintenance_schedules WHERE active = 1 AND next_due BETWEEN ? AND date(?, '+7 days')").get(today, today).n,
      recentTickets: recentTickets(db, `t.status IN ${ACTIVE} AND ${ticketScope}`, ticketArgs),
      liveDevices: liveDevices(db, "1 = 1", []),
      mapDevices: mapPins(db, "1 = 1", []),
      statusChanges: statusChanges(db, "1 = 1", []),
      health: health(db),
      byStatus: Object.fromEntries(db.prepare(`SELECT t.status, COUNT(*) AS n FROM tickets t WHERE t.status IN ${ACTIVE} AND ${ticketScope} GROUP BY t.status`).all(...ticketArgs).map((r) => [r.status, r.n])),
      byPriority: Object.fromEntries(db.prepare(`SELECT t.priority, COUNT(*) AS n FROM tickets t WHERE t.status IN ${ACTIVE} AND ${ticketScope} GROUP BY t.priority`).all(...ticketArgs).map((r) => [r.priority, r.n])),
      trend: ticketTrend(db, ticketScope, ticketArgs),
      ahead: aheadFor(db, actor),
    };
    if (actor.role === "admin") {
      Object.assign(data, {
        organizationsPending: db.prepare("SELECT COUNT(*) AS n FROM organizations WHERE status = 'pending'").get().n,
        organizationsActive: db.prepare("SELECT COUNT(*) AS n FROM organizations WHERE status = 'active'").get().n,
        paymentsPending: db.prepare("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending'").get().n,
        invoicesOverdue: db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE status = 'issued' AND due_date < ?").get(today).n,
        renewalsDue: db.prepare("SELECT COUNT(*) AS n FROM organizations WHERE subscription_status = 'active' AND renewal_date <= date(?, '+14 days')").get(today).n,
        emailFailed: db.prepare("SELECT COUNT(*) AS n FROM email_outbox WHERE status = 'failed'").get().n,
        finance: db.prepare(`
          SELECT (SELECT COALESCE(SUM(amount_ugx), 0) FROM payments WHERE status = 'verified' AND confirmed_at >= ?) AS verifiedThisMonth,
                 (SELECT COALESCE(SUM(amount_ugx), 0) FROM payments WHERE status = 'pending') AS pendingAmount,
                 (SELECT COALESCE(SUM(amount), 0) FROM invoices WHERE status = 'issued') AS outstanding
        `).get(`${today.slice(0, 7)}-01`),
        activity: db.prepare(`
          SELECT a.action, a.entity_type, a.entity_id, a.created_at, u.name AS actor_name, o.name AS organization_name
          FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN organizations o ON o.id = a.organization_id
          ORDER BY a.id DESC LIMIT 8
        `).all().map((a) => ({ action: a.action, entityType: a.entity_type, entityId: a.entity_id, at: a.created_at, actorName: a.actor_name || "System", organizationName: a.organization_name || "" })),
      });
    }
    return data;
  }
  const orgId = actor.organizationId;
  const org = db.prepare("SELECT o.*, p.name AS plan_name FROM organizations o LEFT JOIN service_plans p ON p.id = o.plan_id WHERE o.id = ?").get(orgId);
  const mine = actor.role === "customer_user";
  const ticketWhere = mine ? "t.organization_id = ? AND t.created_by = ?" : "t.organization_id = ?";
  const ticketArgs = mine ? [orgId, actor.id] : [orgId];
  const data = {
    role: actor.role,
    organization: { name: org.name, status: org.status, planName: org.plan_name || "", subscriptionStatus: org.subscription_status, renewalDate: org.renewal_date, suspensionReason: org.suspension_reason || "" },
    tickets: db.prepare(`
      SELECT SUM(CASE WHEN t.status IN ${ACTIVE} THEN 1 ELSE 0 END) AS open,
             SUM(CASE WHEN t.status = 'pending_customer' THEN 1 ELSE 0 END) AS waiting_on_you,
             SUM(CASE WHEN t.status = 'resolved' THEN 1 ELSE 0 END) AS resolved
      FROM tickets t WHERE ${ticketWhere}
    `).get(...ticketArgs),
    devices: deviceCounts(db, mine ? "organization_id = ? AND assigned_user_id = ?" : "organization_id = ?", mine ? [orgId, actor.id] : [orgId]),
    incidentsOpen: db.prepare("SELECT COUNT(*) AS n FROM incidents WHERE organization_id = ? AND status = 'open' AND customer_visible = 1").get(orgId).n,
    upcomingMaintenance: db.prepare("SELECT title, next_due FROM maintenance_schedules WHERE organization_id = ? AND active = 1 ORDER BY next_due LIMIT 5").all(orgId).map((m) => ({ title: m.title, nextDue: m.next_due })),
    windows: db.prepare("SELECT title, starts_at, ends_at FROM maintenance_windows WHERE (organization_id IS NULL OR organization_id = ?) AND ends_at > ? ORDER BY starts_at LIMIT 3").all(orgId, nowIso()).map((w) => ({ title: w.title, startsAt: w.starts_at, endsAt: w.ends_at })),
    recentTickets: recentTickets(db, ticketWhere, ticketArgs),
    liveDevices: liveDevices(db, mine ? "d.organization_id = ? AND d.assigned_user_id = ?" : "d.organization_id = ?", mine ? [orgId, actor.id] : [orgId]),
    statusChanges: statusChanges(db, mine ? "d.organization_id = ? AND d.assigned_user_id = ?" : "d.organization_id = ?", mine ? [orgId, actor.id] : [orgId]),
    monitors: liveMonitors(db, mine ? "m.organization_id = ? AND m.customer_visible = 1" : "m.organization_id = ? AND m.customer_visible = 1", [orgId]),
    ahead: aheadFor(db, actor),
    recentIncidents: db.prepare(`
      SELECT id, title, severity, status, started_at FROM incidents
      WHERE organization_id = ? AND customer_visible = 1 ${mine ? "AND (device_id IS NULL OR device_id IN (SELECT id FROM devices WHERE assigned_user_id = ?))" : ""}
      ORDER BY status = 'open' DESC, started_at DESC LIMIT 5
    `).all(...(mine ? [orgId, actor.id] : [orgId])).map((i) => ({ id: i.id, title: i.title, severity: i.severity, status: i.status, startedAt: i.started_at })),
  };
  data.tickets = { open: data.tickets.open || 0, waitingOnYou: data.tickets.waiting_on_you || 0, resolved: data.tickets.resolved || 0 };
  if (!mine) {
    data.billing = db.prepare(`
      SELECT (SELECT COUNT(*) FROM invoices WHERE organization_id = ? AND status = 'issued') AS unpaid,
             (SELECT COUNT(*) FROM invoices WHERE organization_id = ? AND status = 'issued' AND due_date < ?) AS overdue,
             (SELECT COUNT(*) FROM payments WHERE organization_id = ? AND status = 'pending') AS pending
    `).get(orgId, orgId, todayUtc(), orgId);
    const steps = [
      org.status === "active",
      org.subscription_status === "active",
      db.prepare("SELECT COUNT(*) AS n FROM devices WHERE organization_id = ? AND archived_at IS NULL").get(orgId).n > 0,
      db.prepare("SELECT COUNT(*) AS n FROM devices WHERE organization_id = ? AND consent_at IS NOT NULL").get(orgId).n > 0,
    ];
    data.onboardingIncomplete = steps.some((done) => !done);
  }
  return data;
}

function listNotifications({ db, actor, url }) {
  const { page, limit, offset } = pageParams(url);
  const unreadOnly = url.searchParams.get("unread") === "1";
  const where = `user_id = ?${unreadOnly ? " AND read_at IS NULL" : ""}`;
  const total = db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE ${where}`).get(actor.id).n;
  const unread = db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL").get(actor.id).n;
  const items = db.prepare(`SELECT * FROM notifications WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(actor.id, limit, offset).map((n) => ({ id: n.id, title: n.title, body: n.body, kind: n.kind || "general", link: n.link, readAt: n.read_at, createdAt: n.created_at }));
  return { items, unread, page, pageSize: limit, total };
}

function readNotification({ db, actor, params }) {
  const info = db.prepare("UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?").run(nowIso(), params.id, actor.id);
  if (!info.changes) throw new HttpError(404, "Not found.");
  return { ok: true };
}

function readAll({ db, actor }) {
  db.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").run(nowIso(), actor.id);
  return { ok: true };
}

function auditFilters(actor, url) {
  const where = [];
  const args = [];
  if (actor.role === "customer_admin") {
    where.push("a.organization_id = ?");
    args.push(actor.organizationId);
    for (const prefix of CUSTOMER_HIDDEN_PREFIXES) {
      where.push("a.action NOT LIKE ?");
      args.push(`${prefix}%`);
    }
  } else {
    requireRole(actor, "admin");
    if (url.searchParams.get("organizationId")) where.push("a.organization_id = ?"), args.push(Number(url.searchParams.get("organizationId")));
  }
  const p = url.searchParams;
  if (p.get("action")) where.push("a.action LIKE ? ESCAPE '\\'"), args.push(likePattern(p.get("action").slice(0, 60)));
  if (p.get("actor")) where.push("(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')"), args.push(likePattern(p.get("actor").slice(0, 60)), likePattern(p.get("actor").slice(0, 60)));
  if (p.get("entityType")) where.push("a.entity_type = ?"), args.push(p.get("entityType").slice(0, 40));
  if (p.get("entityId")) where.push("a.entity_id = ?"), args.push(p.get("entityId").slice(0, 40));
  if (p.get("q")) where.push("(a.reason LIKE ? ESCAPE '\\' OR a.detail LIKE ? ESCAPE '\\')"), args.push(likePattern(p.get("q").slice(0, 80)), likePattern(p.get("q").slice(0, 80)));
  if (p.get("from")) where.push("a.created_at >= ?"), args.push(`${p.get("from").slice(0, 10)}T00:00:00.000Z`);
  if (p.get("to")) where.push("a.created_at < date(?, '+1 day')"), args.push(p.get("to").slice(0, 10));
  return { clause: where.length ? `WHERE ${where.join(" AND ")}` : "", args };
}

const AUDIT_SELECT = "SELECT a.*, u.name AS actor_name, u.email AS actor_email, u.role AS actor_role, o.name AS organization_name FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN organizations o ON o.id = a.organization_id";

function mapAudit(db, a, actor) {
  const event = mapEvent(db, a, actor);
  return { ...event, actorEmail: a.actor_email || "", organizationId: a.organization_id, organizationName: a.organization_name || "", createdAt: a.created_at, ip: actor.role === "admin" ? a.ip : undefined };
}

function listAudit({ db, actor, url }) {
  const { page, limit, offset } = pageParams(url);
  const { clause, args } = auditFilters(actor, url);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id ${clause}`).get(...args).n;
  const items = db.prepare(`${AUDIT_SELECT} ${clause} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset).map((a) => mapAudit(db, a, actor));
  return { items, page, pageSize: limit, total };
}

function auditSummary({ db, actor, url }) {
  const { clause, args } = auditFilters(actor, url);
  const from = "FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN organizations o ON o.id = a.organization_id";
  const grouped = (select, group, limit, map) => db.prepare(`
    SELECT ${select}, COUNT(*) AS n, MAX(a.created_at) AS lastAt
    ${from} ${clause} GROUP BY ${group} ORDER BY n DESC, lastAt DESC LIMIT ?
  `).all(...args, limit).map(map);
  const totals = db.prepare(`SELECT COUNT(*) AS n, MAX(a.created_at) AS lastAt ${from} ${clause}`).get(...args);
  const privileged = db.prepare(`
    SELECT SUM(CASE WHEN a.action LIKE 'remote.%' THEN 1 ELSE 0 END) AS remoteLaunches,
      SUM(CASE WHEN a.action LIKE 'device.consent%' THEN 1 ELSE 0 END) AS consentChanges,
      SUM(CASE WHEN a.reason IS NULL OR a.reason = '' THEN 1 ELSE 0 END) AS withoutReason
    ${from} ${clause}
  `).get(...args);
  return {
    generatedAt: nowIso(),
    total: totals.n || 0,
    lastEventAt: totals.lastAt || null,
    actions: grouped("a.action AS key", "a.action", 12, (row) => ({ key: row.key, count: row.n, lastAt: row.lastAt })),
    actors: grouped("a.actor_id AS id, MAX(u.name) AS name, MAX(u.role) AS role", "a.actor_id", 8, (row) => ({ id: row.id, name: row.name || "System", role: row.role || null, count: row.n, lastAt: row.lastAt })),
    organizations: grouped("a.organization_id AS id, MAX(o.name) AS name", "a.organization_id", 8, (row) => ({ id: row.id, name: row.name || (row.id ? `Organization ${row.id}` : "Portal-wide"), count: row.n, lastAt: row.lastAt })),
    privileged: {
      remoteLaunches: privileged.remoteLaunches || 0,
      consentChanges: privileged.consentChanges || 0,
      withoutReason: privileged.withoutReason || 0,
    },
  };
}

function auditCsv({ db, actor, url, res }) {
  const { clause, args } = auditFilters(actor, url);
  startStream(res, { type: "text/csv; charset=utf-8", filename: `osvia-audit-${todayUtc()}.csv` });
  streamCsv(res, ["Time", "Actor", "Action", "Entity", "Entity ID", "Organization", "Reason", "IP", "Detail"],
    (limit, offset) => db.prepare(`${AUDIT_SELECT} ${clause} ORDER BY a.id LIMIT ? OFFSET ?`).all(...args, limit, offset),
    (a) => [a.created_at, a.actor_email || "system", a.action, a.entity_type, a.entity_id, a.organization_name || a.organization_id, a.reason, actor.role === "admin" ? a.ip : "", a.detail]);
}

const EDITABLE_SETTINGS = {
  support_email: (v) => (String(v || "").trim() ? assertEmail(v) : ""),
  support_phone: (v) => optionalText(v, 40, "Support phone"),
  invoice_prefix: (v) => {
    const text = String(v || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{1,8}$/.test(text)) throw new HttpError(400, "The invoice prefix uses 1 to 8 letters or digits.");
    return text;
  },
  invoice_due_days: (v) => String(assertInt(v, "Invoice due days", 1, 90)),
  reopen_days: (v) => String(assertInt(v, "Reopen window (days)", 1, 90)),
  auto_close_days: (v) => String(assertInt(v, "Auto-close after (days)", 1, 60)),
  escalation_text: (v) => assertText(v, "Escalation guidance", 1000),
  auto_ticket_from_incidents: (v) => {
    if (v === true || v === 1 || v === "1" || v === "true" || v === "on") return "1";
    if (v === false || v === 0 || v === "0" || v === "false" || v === "" || v === "off") return "0";
    throw new HttpError(400, "Choose whether alerts open tickets automatically.");
  },
  disk_critical_percent: (v) => String(assertInt(v, "Critical disk usage", 1, 100)),
  disk_critical_free_gb: (v) => String(assertInt(v, "Critical free disk space (GB)", 0, 100000)),
  staff_mfa_required: (v) => {
    if (v === true || v === 1 || v === "1" || v === "true" || v === "on") return "1";
    if (v === false || v === 0 || v === "0" || v === "false" || v === "" || v === "off") return "0";
    throw new HttpError(400, "Choose whether the extra sign-in check is required.");
  },
};

function getSettings({ db, actor }) {
  requireRole(actor, "admin");
  const rows = db.prepare("SELECT key, value FROM settings").all();
  return { settings: Object.fromEntries(rows.filter((r) => r.key in EDITABLE_SETTINGS || r.key.startsWith("default_")).map((r) => [r.key, r.value])) };
}

function updateSettings({ db, actor, body }) {
  requireRole(actor, "admin");
  const upsert = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const changed = [];
  for (const [key, validate] of Object.entries(EDITABLE_SETTINGS)) {
    if (body[key] === undefined) continue;
    upsert.run(key, validate(body[key]));
    changed.push(key);
  }
  audit(db, actor.id, "settings.update", "settings", null, null, { changed }, actor.ip);
  return getSettings({ db, actor });
}

function getAIProviderSettings({ db, actor }) {
  requireRole(actor, "admin");
  const config = getOpenAIConfig(db);
  return { configured: Boolean(config.key), model: config.model, source: config.source };
}

function updateAIProviderSettings({ db, actor, body }) {
  requireRole(actor, "admin");
  if (body.clearApiKey !== undefined && typeof body.clearApiKey !== "boolean") throw new HttpError(400, "Invalid key-removal request.");
  if (body.clearApiKey && typeof body.apiKey === "string" && body.apiKey.trim()) throw new HttpError(400, "Save a new key or remove the saved key, not both.");
  const changed = [];
  if (body.apiKey !== undefined) {
    if (typeof body.apiKey !== "string") throw new HttpError(400, "The OpenAI key must be text.");
    const apiKey = body.apiKey.trim();
    if (apiKey) {
      if (apiKey.length < 20 || apiKey.length > 512 || /\s/.test(apiKey)) throw new HttpError(400, "The OpenAI key format is not valid. Paste the key without spaces or line breaks.");
      db.prepare("INSERT INTO settings (key, value) VALUES ('openai_api_key', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(sealSecret(apiKey));
      changed.push("apiKey");
    }
  }
  if (body.clearApiKey) {
    db.prepare("DELETE FROM settings WHERE key = 'openai_api_key'").run();
    changed.push("apiKey");
  }
  if (body.model !== undefined) {
    const model = String(body.model || "").trim();
    if (!model || model.length > 100 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(model)) throw new HttpError(400, "Enter a valid OpenAI model ID using letters, numbers, periods, underscores or hyphens.");
    db.prepare("INSERT INTO settings (key, value) VALUES ('openai_model', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(model);
    changed.push("model");
  }
  const config = getOpenAIConfig(db);
  audit(db, actor.id, "settings.ai_provider.update", "integration", "openai", null, { changed, configured: Boolean(config.key), model: config.model, source: config.source }, actor.ip);
  return { configured: Boolean(config.key), model: config.model, source: config.source };
}

async function testAIProvider({ db, actor, services }) {
  requireRole(actor, "admin");
  rateLimit(db, `openai-test:${actor.id}`, 5, 15, "OpenAI connection tests are limited to 5 every 15 minutes.");
  const config = getOpenAIConfig(db);
  if (!config.key) throw new HttpError(503, "OpenAI is not configured. Add the key in Settings → AI provider.");
  try {
    await requestOpenAI({
      key: config.key,
      model: config.model,
      instructions: "This is a provider connection test. Do not analyze or change anything. Reply with the word OK.",
      input: "Reply with OK.",
      maxOutputTokens: 16,
      fetcher: services?.openAIFetch || globalThis.fetch,
    });
    audit(db, actor.id, "integration.openai.test", "integration", "openai", null, { status: "ok", model: config.model }, actor.ip);
    return { ok: true, model: config.model, detail: "OpenAI accepted the request and returned text." };
  } catch (error) {
    audit(db, actor.id, "integration.openai.test", "integration", "openai", null, { status: error.status === 429 ? "limited" : "error", model: config.model, httpStatus: error.status || 502 }, actor.ip);
    throw error;
  }
}

function system({ db, actor }) {
  requireStaff(actor);
  const outbox = db.prepare("SELECT status, COUNT(*) AS n FROM email_outbox GROUP BY status").all();
  return {
    health: health(db),
    schemaVersion: schemaVersion(db),
    meshConfigured: meshConfigured(),
    smtpConfigured: smtpConfigured(),
    staffMfaRequired: staffMfaRequired(db),
    backupEncrypted: Boolean(process.env.BACKUP_KEY),
    outbox: Object.fromEntries(outbox.map((r) => [r.status, r.n])),
    recentEmailErrors: actor.role === "admin" ? db.prepare("SELECT id, to_email, subject, attempts, last_error, created_at FROM email_outbox WHERE status = 'failed' ORDER BY id DESC LIMIT 10").all() : [],
  };
}

const round = (value, places = 1) => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};

function systemMetrics({ actor }) {
  requireStaff(actor);
  const cpus = os.cpus();
  const totalMemory = os.totalmem();
  const availableMemory = os.freemem();
  const processMemory = process.memoryUsage();
  const load = os.loadavg();
  const dataPath = process.env.DATA_DIR || process.cwd();
  let disk = { path: dataPath, unavailable: true };
  try {
    const stat = fs.statfsSync(dataPath);
    const total = stat.blocks * stat.bsize;
    const available = stat.bavail * stat.bsize;
    disk = {
      path: dataPath,
      totalGb: round(total / 1_000_000_000, 2),
      availableGb: round(available / 1_000_000_000, 2),
      usedPercent: total > 0 ? round(((total - available) / total) * 100, 1) : null,
    };
  } catch { /* keep the explicit unavailable marker */ }
  return {
    scope: "osvia_server",
    measuredAt: nowIso(),
    process: {
      uptimeSeconds: Math.round(process.uptime()),
      memory: {
        rssMb: round(processMemory.rss / 1_048_576, 1),
        heapUsedMb: round(processMemory.heapUsed / 1_048_576, 1),
        heapTotalMb: round(processMemory.heapTotal / 1_048_576, 1),
      },
    },
    host: {
      platform: process.platform,
      arch: process.arch,
      cpuCount: cpus.length,
      cpuModel: cpus[0]?.model ? cpus[0].model.slice(0, 120) : null,
      load: {
        one: round(load[0] ?? 0, 2),
        five: round(load[1] ?? 0, 2),
        fifteen: round(load[2] ?? 0, 2),
        onePerCore: cpus.length ? round((load[0] ?? 0) / cpus.length, 2) : null,
      },
      memory: {
        totalMb: round(totalMemory / 1_048_576, 1),
        availableMb: round(availableMemory / 1_048_576, 1),
        usedPercent: totalMemory > 0 ? round(((totalMemory - availableMemory) / totalMemory) * 100, 1) : null,
      },
      disk,
    },
    network: { measured: false, detail: "Network throughput is not sampled; no value is invented." },
  };
}

async function meshCheck({ db, actor }) {
  requireRole(actor, "admin");
  const result = await checkHealth(db);
  audit(db, actor.id, "meshcentral.check", "integration", "meshcentral", null, { status: result.status }, actor.ip);
  return result;
}

async function meshSync({ db, actor }) {
  requireStaff(actor);
  const result = await syncDevices(db);
  if (result.status === "ok" || result.updated || result.created) meshIncidents(db);
  audit(db, actor.id, "meshcentral.sync", "integration", "meshcentral", null, { status: result.status, created: result.created, updated: result.updated }, actor.ip);
  return result;
}

function backupDir() {
  return path.resolve(process.env.DATA_DIR || "data", "backups");
}

function listBackups({ actor }) {
  requireRole(actor, "admin");
  const dir = backupDir();
  if (!fs.existsSync(dir)) return { items: [] };
  const items = fs.readdirSync(dir).filter((name) => /\.(sqlite|enc)$/.test(name)).map((name) => {
    const stat = fs.statSync(path.join(dir, name));
    return { name, size: stat.size, createdAt: stat.mtime.toISOString(), encrypted: name.endsWith(".enc") };
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { items, directory: "DATA_DIR/backups", encryptionConfigured: Boolean(process.env.BACKUP_KEY) };
}

function createBackup({ db, actor }) {
  requireRole(actor, "admin");
  const file = backupDatabase(db, backupDir(), { label: "osvia-manual" });
  pruneBackups(backupDir(), Number(process.env.BACKUP_KEEP || 14));
  audit(db, actor.id, "backup.create", "backup", path.basename(file), null, null, actor.ip);
  return { name: path.basename(file), message: "Backup written on the server. Copy the backups folder to another machine or drive." };
}

function hostOf(target) {
  const text = String(target || "").trim();
  if (!text) return "";
  try {
    if (text.includes("://")) return new URL(text).hostname.toLowerCase();
  } catch {
    /* a plain host name is compared as typed */
  }
  return text.replace(/:\d+$/, "").toLowerCase();
}

function sameHost(value, host) {
  return String(value || "").trim().toLowerCase() === host;
}

function mayCheck(db, actor, host) {
  if (isStaff(actor)) return true;
  const org = actor.organizationId;
  const assigned = actor.role === "customer_user" ? " AND assigned_user_id = ?" : "";
  const args = actor.role === "customer_user" ? [org, actor.id] : [org];
  const devices = db.prepare(`SELECT address, last_seen_ip FROM devices WHERE organization_id = ? AND archived_at IS NULL${assigned}`).all(...args);
  if (devices.some((row) => sameHost(row.address, host) || sameHost(row.last_seen_ip, host))) return true;
  if (actor.role === "customer_user") return false;
  const monitors = db.prepare("SELECT target FROM monitors WHERE organization_id = ? AND active = 1 AND customer_visible = 1").all(org);
  return monitors.some((row) => hostOf(row.target) === host);
}

function knownRecords(db, actor, host) {
  const deviceSql = ["d.archived_at IS NULL", "(lower(ifnull(d.address, '')) = ? OR lower(ifnull(d.last_seen_ip, '')) = ?)"];
  const deviceArgs = [host, host];
  const monitorSql = [];
  const monitorArgs = [];
  if (!isStaff(actor)) {
    deviceSql.push("d.organization_id = ?");
    deviceArgs.push(actor.organizationId);
    monitorSql.push("m.organization_id = ?");
    monitorArgs.push(actor.organizationId);
    if (actor.role === "customer_user") {
      deviceSql.push("d.assigned_user_id = ?");
      deviceArgs.push(actor.id);
    }
  }
  const devices = db.prepare(`
    SELECT d.id, d.name, o.name AS organization_name FROM devices d
    JOIN organizations o ON o.id = d.organization_id
    WHERE ${deviceSql.join(" AND ")} ORDER BY d.name LIMIT 5
  `).all(...deviceArgs).map((row) => ({ id: row.id, name: row.name, organizationName: isStaff(actor) ? row.organization_name : "" }));
  const scoped = monitorSql.length ? monitorSql.join(" AND ") : "1 = 1";
  const monitors = db.prepare(`SELECT m.id, m.name, m.target FROM monitors m WHERE ${scoped}`).all(...monitorArgs)
    .filter((row) => hostOf(row.target) === host)
    .slice(0, 5)
    .map((row) => ({ id: row.id, name: row.name }));
  return { devices, monitors };
}

async function checkTool({ db, actor, body }) {
  rateLimit(db, `tool-check:${actor.id}`, 20, 15, "Too many checks. Wait a few minutes and try again.");
  const host = normalizeCheckHost(body?.host).toLowerCase();
  if (!mayCheck(db, actor, host)) {
    throw new HttpError(403, "You can only check computers and websites that belong to your organization.");
  }
  const report = await checkHost(host);
  return { ...report, ...knownRecords(db, actor, host) };
}

export const routes = [
  ["GET", "/api/dashboard", dashboard],
  ["POST", "/api/tools/check", checkTool],
  ["GET", "/api/notifications", listNotifications, { mfaExempt: true }],
  ["POST", "/api/notifications/:id/read", readNotification, { mfaExempt: true }],
  ["POST", "/api/notifications/read-all", readAll, { mfaExempt: true }],
  ["GET", "/api/audit", listAudit],
  ["GET", "/api/audit/summary", auditSummary],
  ["GET", "/api/audit/export.csv", auditCsv],
  ["GET", "/api/settings", getSettings],
  ["PATCH", "/api/settings", updateSettings],
  ["GET", "/api/settings/ai-provider", getAIProviderSettings],
  ["PATCH", "/api/settings/ai-provider", updateAIProviderSettings],
  ["POST", "/api/settings/ai-provider/test", testAIProvider],
  ["GET", "/api/system", system],
  ["GET", "/api/system/metrics", systemMetrics],
  ["POST", "/api/integrations/meshcentral/check", meshCheck],
  ["POST", "/api/integrations/meshcentral/sync", meshSync],
  ["GET", "/api/admin/backups", listBackups],
  ["POST", "/api/admin/backups", createBackup],
];
