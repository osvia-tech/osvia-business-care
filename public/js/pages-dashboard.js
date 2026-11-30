import { api, badge, button, card, clear, confirmDialog, dialog, empty, errorBox, fmtDate, fmtDateTime, fmtRelative, h, icon, isRole, label, money, skeleton, state, toast } from "./core.js";
import { actionText } from "./history.js";

const STATUS_ORDER = ["new", "open", "in_progress", "pending_customer"];
const PRIORITY_ORDER = ["urgent", "high", "normal", "low"];
const HEALTH_NAMES = { meshcentral: "MeshCentral", smtp: "Email (SMTP)", monitor_runner: "Monitoring checks", device_runner: "Device checks", scheduler: "Background jobs", backup: "Backups" };

function greeting() {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Africa/Kampala" }).format(new Date()));
  return hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
}

function todayLine() {
  return new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Kampala" }).format(new Date());
}

function kpi(title, value, { iconName, tone = "", hint = "", href = null, meter = null }) {
  const inner = [
    h("div", { class: "kpi-top" }, h("span", { class: `kpi-icon ${tone}` }, icon(iconName)), h("span", { class: "kpi-label" }, title)),
    h("div", { class: "kpi-value" }, value),
    meter !== null ? meterBar(meter, tone) : null,
    hint ? h("div", { class: "kpi-hint" }, hint) : null,
  ];
  return href ? h("a", { class: "kpi", href }, inner) : h("div", { class: "kpi" }, inner);
}

function meterBar(fraction, tone) {
  const fill = h("span", { class: `meter-fill ${tone}` });
  fill.style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
  return h("div", { class: "meter", role: "img", "aria-label": `${Math.round(fraction * 100)}%` }, fill);
}

function attentionItems(d, admin) {
  const items = [
    [d.tickets.breached, "SLA breached", "bad", "#/tickets?breached=1", "alert"],
    [d.tickets.urgent, "Urgent tickets open", "bad", "#/tickets?priority=urgent", "alert"],
    [d.tickets.unassigned, "Unassigned tickets", "warn", "#/tickets?assigned=none", "ticket"],
    [d.tickets.dueSoon, "Replies due within 2 hours", "warn", "#/tickets", "clock"],
    [d.monitors.down, "Monitors down", "bad", "#/monitoring", "pulse"],
    [d.monitors.stale, "Monitors without fresh results", "warn", "#/monitoring", "pulse"],
    [d.incidentsOpen, "Open incidents", "bad", "#/incidents", "alert"],
    [d.maintenanceOverdue, "Maintenance overdue", "warn", "#/maintenance", "wrench"],
  ];
  if (admin) {
    items.push(
      [d.organizationsPending, "Organizations awaiting approval", "warn", "#/organizations?status=pending", "building"],
      [d.paymentsPending, "Payments to verify", "warn", "#/billing", "money"],
      [d.invoicesOverdue, "Overdue invoices", "bad", "#/billing?tab=invoices", "money"],
      [d.emailFailed, "Emails failed to send", "bad", "#/settings?tab=system", "alert"],
    );
  }
  for (const [name, item] of Object.entries(d.health)) {
    if (item.status === "error" || item.status === "stale") items.push([1, `${HEALTH_NAMES[name] || label(name)}: ${label(item.status)}`, item.status === "error" ? "bad" : "warn", "#/settings?tab=system", "settings"]);
  }
  return items.filter(([count]) => count > 0);
}

function attentionCard(d, admin) {
  const items = attentionItems(d, admin);
  if (!items.length) {
    return h("section", { class: "attention clear-state" }, h("span", { class: "kpi-icon ok" }, icon("check")), h("div", {}, h("strong", {}, "All clear"), h("p", { class: "muted small" }, "No breached tickets, failing monitors or items waiting for you.")));
  }
  return h("section", { class: "attention", "aria-label": "Needs attention" },
    h("h2", {}, "Needs attention"),
    h("div", { class: "attention-list" }, items.map(([count, text, tone, href, iconName]) => h("a", { class: `attention-item ${tone}`, href },
      icon(iconName), h("span", { class: "attention-count" }, count), h("span", {}, text)))));
}

function trendChart(trend) {
  const width = 720;
  const height = 214;
  const pad = { left: 38, right: 12, top: 12, bottom: 34 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const max = Math.max(1, ...trend.map((t) => Math.max(t.opened, t.resolved)));
  const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const totals = trend.reduce((acc, t) => ({ opened: acc.opened + t.opened, resolved: acc.resolved + t.resolved }), { opened: 0, resolved: 0 });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "activity-chart");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Last 14 days: ${totals.opened} tickets opened, ${totals.resolved} resolved`);
  const add = (tag, attrs) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    svg.append(node);
    return node;
  };
  for (let i = 0; i <= 4; i += 1) {
    const value = Math.round((max * i) / 4);
    const y = pad.top + plotHeight - (i / 4) * plotHeight;
    add("line", { x1: pad.left, y1: y, x2: width - pad.right, y2: y, class: "chart-gridline" });
    const axis = add("text", { x: pad.left - 9, y: y + 4, "text-anchor": "end", class: "chart-axis-label" });
    axis.textContent = String(value);
  }
  const xAt = (index) => pad.left + (trend.length <= 1 ? plotWidth / 2 : (index / (trend.length - 1)) * plotWidth);
  const yAt = (value) => pad.top + plotHeight - (value / max) * plotHeight;
  for (const [key, color, fill] of [["opened", "#1874d1", "rgba(24,116,209,.10)"], ["resolved", "#14975d", "rgba(20,151,93,.08)"]]) {
    const points = trend.map((item, index) => [xAt(index), yAt(item[key])]);
    if (!points.length) continue;
    const linePath = points.map(([x, y], index) => `${index ? "L" : "M"}${x},${y}`).join(" ");
    const areaPath = `${linePath} L${points.at(-1)[0]},${pad.top + plotHeight} L${points[0][0]},${pad.top + plotHeight} Z`;
    add("path", { d: areaPath, fill, class: "chart-area" });
    add("path", { d: linePath, fill: "none", stroke: color, "stroke-width": 3, "stroke-linecap": "round", "stroke-linejoin": "round" });
    points.forEach(([x, y], index) => add("circle", { cx: x, cy: y, r: 3.2, fill: color, class: "chart-point", "aria-label": `${trend[index].day}: ${trend[index][key]} ${key}` }));
  }
  trend.forEach((item, index) => {
    if (index % 2 !== 0 && index !== trend.length - 1) return;
    const date = dayFmt.format(new Date(`${item.day}T12:00:00Z`));
    const text = add("text", { x: xAt(index), y: height - 8, "text-anchor": index === 0 ? "start" : index === trend.length - 1 ? "end" : "middle", class: "chart-axis-label" });
    text.textContent = date;
  });
  return h("div", {},
    h("div", { class: "legend" }, h("span", {}, h("i", { class: "swatch opened" }), `Opened (${totals.opened})`), h("span", {}, h("i", { class: "swatch resolved" }), `Resolved (${totals.resolved})`)),
    svg);
}

function breakdown(title, counts, order, tones) {
  const total = order.reduce((sum, key) => sum + (counts[key] || 0), 0);
  const bar = h("div", { class: "stack-bar" });
  for (const key of order) {
    if (!counts[key]) continue;
    const seg = h("span", { class: `seg ${tones[key]}`, title: `${label(key)}: ${counts[key]}` });
    seg.style.width = `${(counts[key] / total) * 100}%`;
    bar.append(seg);
  }
  return h("div", { class: "breakdown" },
    h("div", { class: "breakdown-head" }, h("h3", {}, title), h("span", { class: "muted small" }, `${total} active`)),
    total ? bar : h("div", { class: "stack-bar empty-bar" }),
    h("ul", { class: "breakdown-legend" }, order.map((key) => h("li", {}, h("i", { class: `swatch ${tones[key]}` }), h("span", { class: "grow" }, label(key)), h("strong", {}, counts[key] || 0)))));
}

function ticketList(items) {
  if (!items.length) return empty("No open tickets", "New requests appear here.");
  return h("ul", { class: "ticket-feed" }, items.map((t) => h("li", {}, h("a", { href: `#/tickets/${t.id}` },
    h("span", { class: `prio-dot ${t.priority}`, title: label(t.priority) }),
    h("span", { class: "grow" }, h("strong", { class: "block" }, t.title), h("small", { class: "muted" }, `${t.number} · ${t.organizationName} · ${fmtRelative(t.createdAt)}`)),
    t.breached ? badge("breached", "SLA breached") : null, badge(t.status)))));
}

function healthList(health) {
  return h("ul", { class: "health-list" }, Object.entries(health).map(([name, item]) => h("li", {},
    h("div", {}, h("strong", {}, HEALTH_NAMES[name] || label(name)), h("small", { class: "muted" }, item.detail || "")),
    h("div", { class: "right" }, badge(item.status), item.checkedAt ? h("small", { class: "muted" }, fmtRelative(item.checkedAt)) : null))));
}

function activityFeed(items) {
  if (!items.length) return empty("No activity yet");
  return h("ul", { class: "activity" }, items.map((a) => h("li", {},
    h("span", { class: `activity-dot${/failed|blocked/.test(a.action) ? " bad" : ""}` }),
    h("div", { class: "grow" }, h("span", {}, h("strong", {}, a.actorName), " ", actionText(a.action), a.organizationName ? h("span", { class: "muted" }, ` · ${a.organizationName}`) : null),
      h("small", { class: "muted block" }, fmtRelative(a.at))))));
}

function priorityDonut(counts = {}) {
  const colors = { urgent: "var(--bad)", high: "var(--warn)", normal: "var(--brand)", low: "var(--muted)" };
  const total = PRIORITY_ORDER.reduce((sum, key) => sum + (counts[key] || 0), 0);
  let cursor = 0;
  const slices = PRIORITY_ORDER.filter((key) => counts[key] > 0).map((key) => {
    const start = cursor;
    cursor += (counts[key] / (total || 1)) * 100;
    return `${colors[key]} ${start}% ${cursor}%`;
  });
  const donut = h("div", { class: "priority-donut", role: "img", "aria-label": `${total} active tickets by priority` },
    h("div", { class: "priority-donut-hole" }, h("strong", {}, total), h("small", {}, "active")));
  donut.style.background = slices.length ? `conic-gradient(${slices.join(",")})` : "var(--surface-2)";
  return h("div", { class: "priority-layout" }, donut,
    h("ul", { class: "breakdown-legend priority-legend" }, PRIORITY_ORDER.map((key) => h("li", {},
      h("i", { class: `swatch ${key === "urgent" ? "bad" : key === "high" ? "warn" : key === "normal" ? "primary" : "muted"}` }),
      h("span", { class: "grow" }, label(key)), h("strong", {}, counts[key] || 0)))));
}

function actionTile(title, detail, iconName, href, onClick = null, tone = "") {
  const children = [h("span", { class: `action-tile-icon ${tone}` }, icon(iconName)), h("strong", {}, title), h("small", {}, detail)];
  if (onClick) {
    const tile = button("", onClick, { kind: "action-tile" });
    tile.append(...children);
    return tile;
  }
  return h("a", { class: "action-tile", href }, children);
}

function openDashboardDiagnostics() {
  const input = h("input", { type: "text", maxlength: 253, placeholder: "Device host or website", "aria-label": "Computer or website to check", autocomplete: "off", spellcheck: "false" });
  const result = h("div", { class: "check-result" });
  const submit = button("Run check", null, { kind: "primary", type: "submit", iconName: "pulse" });
  const form = h("form", { class: "check-form", onsubmit: async (event) => {
    event.preventDefault();
    submit.disabled = true;
    clear(result, h("p", { class: "muted small" }, "Checking from the OSVIA server…"));
    try {
      clear(result, renderCheck(await api("POST", "/api/tools/check", { host: input.value })));
    } catch (error) {
      clear(result, h("p", { class: "form-error", role: "alert" }, error.message));
    } finally {
      submit.disabled = false;
    }
  } }, input, submit);
  dialog("Run diagnostics", [
    h("p", { class: "muted small" }, "Checks run from the OSVIA server. You may check devices and websites you are authorized to manage; the portal returns measured DNS, reachability, port, and certificate results."),
    form,
    result,
  ]);
  input.focus();
}

function quickActions(main) {
  const createTicket = async () => {
    const { newTicketDialog } = await import("./pages-main.js");
    await newTicketDialog(() => loadDashboard(main));
  };
  const admin = state.me.role === "admin";
  const tiles = [
    actionTile("Register device", "Open asset inventory", "device", "#/devices"),
    actionTile("Create ticket", "Start a support request", "plus", null, createTicket),
    actionTile("Discover devices", "Open network map", "search", "#/map"),
    actionTile("Run diagnostics", "Test an authorized host", "pulse", null, openDashboardDiagnostics, "warm"),
    actionTile("Schedule maintenance", "Plan preventive work", "calendar", "#/maintenance"),
    admin ? actionTile("Run backup", "Create a server backup", "download", null, async () => {
      const confirmed = await confirmDialog("Create a server backup", "This writes a new backup file on the portal server and records the action in the audit log. Continue?", { confirmLabel: "Create backup" });
      if (!confirmed) return;
      const result = await api("POST", "/api/admin/backups");
      toast(result.message);
    }, "blue") : actionTile("Remote Desk", "Review consent and readiness", "remote", "#/remote", null, "blue"),
    actionTile("Generate report", "Open operational reports", "chart", "#/reports", null, "purple"),
    admin ? actionTile("Manage settings", "System and portal setup", "settings", "#/settings", null, "blue") : actionTile("Open monitoring", "Review live service checks", "pulse", "#/monitoring", null, "green"),
    admin ? actionTile("Add user", "Manage OSVIA team access", "users", "#/team", null, "purple") : actionTile("View incidents", "Review active incidents", "alert", "#/incidents", null, "warm"),
  ];
  return card("Quick Actions", h("div", { class: "action-grid" }, tiles));
}

function systemHealthCard(health) {
  const entries = Object.entries(health || {});
  const healthy = entries.filter(([, item]) => item.status === "ok").length;
  const total = entries.length;
  const percent = total ? Math.round((healthy / total) * 100) : null;
  const ring = h("div", { class: "system-health-ring", role: "img", "aria-label": percent === null ? "No service health data reported" : `${percent}% of tracked services are healthy` },
    h("div", { class: "system-health-hole" }, h("strong", {}, percent === null ? "—" : `${percent}%`), h("small", {}, "healthy")));
  if (percent !== null) ring.style.background = `conic-gradient(var(--ok) ${percent}%, var(--surface-2) ${percent}% 100%)`;
  const list = h("ul", { class: "health-mini-list" }, entries.slice(0, 4).map(([name, item]) => h("li", {},
    h("span", { class: `health-status-dot ${item.status === "ok" ? "ok" : item.status === "error" || item.status === "stale" ? "bad" : "warn"}` }),
    h("strong", {}, HEALTH_NAMES[name] || label(name)), badge(item.status))));
  return card("System Health", [
    h("div", { class: "system-health-overview" }, ring, h("div", {},
      h("strong", {}, total ? `${healthy} of ${total} tracked services healthy` : "No service checks reported"),
      h("small", { class: "muted block" }, total && healthy < total ? "A service may need configuration or attention." : "Based on recorded portal health checks."))),
    list,
  ], { actions: state.me.role === "admin" ? h("a", { href: "#/settings?tab=system", class: "link" }, "View details") : null });
}

function serviceStatusCard(d) {
  const health = d.health || {};
  const online = d.devices.online || 0;
  const offline = d.devices.offline || 0;
  const unknown = d.devices.unknown || 0;
  const monitorUp = Math.max(0, (d.monitors.total || 0) - (d.monitors.down || 0) - (d.monitors.stale || 0) - (d.monitors.unknown || 0));
  const items = [
    ["Device reachability", `${online} online · ${offline} offline · ${unknown} not checked`, offline ? "offline" : unknown ? "unknown" : "online"],
    ["Website monitors", d.monitors.total ? `${monitorUp} up · ${d.monitors.down} down · ${d.monitors.stale} stale` : "No monitors configured", d.monitors.down ? "down" : d.monitors.stale || d.monitors.unknown ? "stale" : d.monitors.total ? "up" : "unknown"],
    ["Device-check service", health.device_runner?.detail || "No recent check detail", health.device_runner?.status || "unknown"],
    ["MeshCentral integration", health.meshcentral?.detail || "No recent integration detail", health.meshcentral?.status || "unknown"],
  ];
  return card("Server & Network Status", [
    h("ul", { class: "service-status-list" }, items.map(([name, detail, status]) => h("li", {},
      h("span", { class: "service-status-icon" }, icon(name === "Device reachability" ? "device" : name === "Website monitors" ? "pulse" : name === "MeshCentral integration" ? "remote" : "activity")),
      h("div", { class: "grow" }, h("strong", {}, name), h("small", { class: "muted block" }, detail)), badge(status)))),
    h("p", { class: "muted small status-disclaimer" }, "Portal-reported checks only. Host metrics below are measured on the OSVIA server, not customer endpoints; network throughput is not sampled."),
  ], { actions: h("a", { href: "#/monitoring", class: "link" }, "Monitoring") });
}

function serverMetricsCard() {
  const loadValue = h("strong", { class: "telemetry-value" }, "—");
  const memoryValue = h("strong", { class: "telemetry-value" }, "—");
  const diskValue = h("strong", { class: "telemetry-value" }, "—");
  const loadDetail = h("small", { class: "muted telemetry-detail" }, "1 / 5 / 15 minute load —");
  const memoryDetail = h("small", { class: "muted telemetry-detail" }, "Host memory —");
  const diskDetail = h("small", { class: "muted telemetry-detail" }, "Portal data volume —");
  const sampledAt = h("small", { class: "muted telemetry-timestamp" }, "Reading server measurements…");
  const loadFill = h("span", { class: "telemetry-meter-fill" });
  const memoryFill = h("span", { class: "telemetry-meter-fill" });
  const diskFill = h("span", { class: "telemetry-meter-fill" });
  const metric = (name, unit, value, fill, detail) => h("div", { class: "telemetry-metric" },
    h("div", { class: "telemetry-metric-head" }, h("strong", {}, name), h("small", { class: "muted" }, unit)),
    value,
    h("div", { class: "telemetry-meter", role: "img", "aria-label": `${name} measured level` }, fill),
    detail);
  const body = h("div", { class: "telemetry-body" },
    h("p", { class: "muted small telemetry-note" }, "Measured on the OSVIA portal server only — not customer devices. Load is the one-minute average divided by CPU count; network throughput is not sampled."),
    h("div", { class: "telemetry-metrics" },
      metric("Server load", "per core", loadValue, loadFill, loadDetail),
      metric("Host memory", "% used", memoryValue, memoryFill, memoryDetail),
      metric("Data disk", "% used", diskValue, diskFill, diskDetail)),
    sampledAt);
  const panel = card("OSVIA Server Metrics", body, { cls: "telemetry-card", actions: badge("ok", "MEASURED") });
  const width = (value) => `${Math.round(Math.max(0, Math.min(100, Number(value) || 0)))}%`;
  let busy = false;
  const refresh = async () => {
    if (busy) return;
    busy = true;
    try {
      const m = await api("GET", "/api/system/metrics");
      const load = m.host?.load || {};
      const memory = m.host?.memory || {};
      const disk = m.host?.disk || {};
      const loadPerCore = load.onePerCore == null ? 0 : load.onePerCore;
      loadValue.textContent = `${loadPerCore}`;
      loadFill.style.width = width(loadPerCore * 100);
      loadDetail.textContent = `1 / 5 / 15: ${load.one ?? "—"} · ${load.five ?? "—"} · ${load.fifteen ?? "—"} across ${m.host?.cpuCount ?? "?"} CPUs`;
      memoryValue.textContent = memory.usedPercent == null ? "—" : `${memory.usedPercent}%`;
      memoryFill.style.width = width(memory.usedPercent);
      memoryDetail.textContent = `${memory.availableMb ?? "—"} MB free of ${memory.totalMb ?? "—"} MB`;
      diskValue.textContent = disk.unavailable || disk.usedPercent == null ? "—" : `${disk.usedPercent}%`;
      diskFill.style.width = width(disk.usedPercent);
      diskDetail.textContent = disk.unavailable ? "Disk measurement unavailable" : `${disk.availableGb ?? "—"} GB free of ${disk.totalGb ?? "—"} GB`;
      const heap = m.process?.memory?.heapUsedMb;
      const uptime = m.process?.uptimeSeconds;
      sampledAt.textContent = `Sampled ${fmtDateTime(m.measuredAt)} · portal heap ${heap ?? "—"} MB · uptime ${uptime == null ? "—" : Math.floor(uptime / 3600)} h`;
    } catch (error) {
      sampledAt.textContent = `Server metrics unavailable: ${error?.message || "request failed"}`;
    } finally {
      busy = false;
    }
  };
  refresh();
  const timer = setInterval(() => {
    if (!panel.isConnected) clearInterval(timer);
    else refresh();
  }, 30000);
  return panel;
}

function deviceDiscoveryCard(d) {
  const values = [
    ["Managed", d.devices.total || 0, "device"],
    ["Online", d.devices.online || 0, "check"],
    ["On map", d.devices.onMap || 0, "map"],
    ["Linked & consented", d.devices.remoteReady || 0, "remote"],
  ];
  return card("Device Discovery", [
    h("p", { class: "muted small" }, "Counts reflect registered portal devices and their latest reported state; discovery does not silently install agents."),
    h("div", { class: "discovery-stats" }, values.map(([name, value, iconName]) => h("div", {}, h("span", {}, icon(iconName)), h("strong", {}, value), h("small", {}, name)))),
    h("a", { class: "btn small primary", href: "#/map" }, "Open device map"),
  ]);
}

function currentAlertsCard(d, admin) {
  const items = attentionItems(d, admin);
  const body = items.length
    ? h("ul", { class: "alert-list" }, items.slice(0, 5).map(([count, text, tone, href, iconName]) => h("li", {},
      h("span", { class: `alert-icon ${tone}` }, icon(iconName)), h("a", { href }, h("strong", {}, text), h("small", { class: "muted block" }, count === 1 ? "1 item currently needs attention" : `${count} items currently need attention`)))))
    : h("div", { class: "alerts-clear" }, icon("check"), h("div", {}, h("strong", {}, "No current alerts"), h("small", { class: "muted block" }, "No failing checks or open attention items are reported.")));
  return card("Recent Alerts", body);
}

function remoteSecurityCard(d) {
  const ready = d.devices.remoteReady || 0;
  return card("Secure Remote Support", [
    h("div", { class: "security-card-intro" }, h("span", { class: "security-mark" }, icon("shield")), h("div", {},
      h("strong", {}, `${ready} device${ready === 1 ? "" : "s"} linked and consented`),
      h("small", {}, "Remote Desk adds live agent health, service status and freshness before a session opens."))),
    h("ul", { class: "security-points" },
      h("li", {}, icon("check"), "Sessions are recorded with a reason."),
      h("li", {}, icon("check"), "Customer admins can withdraw consent.")),
    h("div", { class: "row-actions" },
      h("a", { class: "btn small primary", href: "#/remote" }, "Open Remote Desk"),
      h("a", { class: "btn small ghost", href: "#/map" }, "Open Map")),
  ], { cls: "security-feature" });
}

function remoteDeskCard(d) {
  const ready = d.devices.remoteReady || 0;
  return card("Remote Desk", h("div", { class: "remote-card-body" },
    h("div", { class: "remote-ready" }, h("span", { class: "remote-ready-icon" }, icon("remote")),
      h("div", {}, h("strong", {}, ready), h("span", {}, "linked and consented agents"))),
    h("p", { class: "muted small" }, ready
      ? "Open Remote Desk to confirm live agent health before an authorized session."
      : "No devices are linked with consent. Check agent enrollment and consent in Remote Desk."),
    h("div", { class: "row-actions" },
      h("a", { class: "btn primary small", href: "#/remote" }, "Open Remote Desk"),
      h("a", { class: "btn ghost small", href: "#/devices" }, "Device inventory"))));
}

function deviceCoverageCard(d) {
  const items = [
    ["Online", d.devices.online || 0, "ok"],
    ["Offline", d.devices.offline || 0, "bad"],
    ["Not checked", d.devices.unknown || 0, "warn"],
  ];
  return card("Device coverage", h("div", {},
    h("p", { class: "muted small" }, `${d.devices.total || 0} managed devices in the current staff view.`),
    h("div", { class: "coverage-list" }, items.map(([name, count, tone]) => h("a", { href: "#/devices", class: "coverage-item" },
      h("span", { class: `coverage-dot ${tone}` }), h("span", { class: "grow" }, name), h("strong", {}, count)))),
    h("a", { href: "#/devices", class: "link coverage-link" }, "Open device inventory")));
}

function deviceTile(dev) {
  return h("a", { class: `device-tile ${dev.reachability}`, href: `#/devices/${dev.id}` },
    h("div", { class: "device-tile-top" }, h("strong", {}, dev.name), badge(dev.reachability)),
    h("small", { class: "muted block" }, [dev.organizationName, dev.assignedUserName].filter(Boolean).join(" · ") || "Unassigned"),
    h("small", { class: "muted block" }, dev.lastChecked ? `Checked ${fmtRelative(dev.lastChecked)}` : "Not checked yet"),
    dev.hasLocation ? h("small", { class: "muted block" }, "On the map") : null);
}

function remoteConsentCard(d) {
  const devices = d.liveDevices || [];
  const linked = devices.filter((dev) => dev.agentLinked).length;
  const consented = devices.filter((dev) => dev.consentAt).length;
  return card("Remote support & consent", h("div", {},
    h("p", { class: "muted small" }, `${linked} device(s) linked to OSVIA and ${consented} with recorded consent. OSVIA starts a remote session only after consent is recorded; every session is listed on the device page.`),
    devices.length
      ? h("ul", { class: "mini-list" }, devices.slice(0, 5).map((dev) => h("li", {},
        h("a", { href: `#/devices/${dev.id}` }, h("span", { class: "grow" }, dev.name)),
        dev.agentLinked ? badge("info", "Agent linked") : badge("muted", "No agent"),
        dev.consentAt ? badge("ok", "Consent given") : badge("muted", "Not given"))))
      : empty("No devices yet", "Add a device to manage remote-support consent.")),
  { actions: isRole("customer_admin") ? h("a", { href: "#/devices", class: "link" }, "Manage consent") : null });
}

function dashboardMap(devices) {
  if (!devices?.length) {
    return empty("No devices on the map yet", "Open Map to read MeshCentral GPS and public IPs.");
  }
  const first = devices[0];
  return h("div", { class: "dash-map" },
    h("iframe", { class: "gmap", src: first.location.embedUrl, title: `Google Map of ${first.name}`, loading: "lazy", referrerpolicy: "origin", allow: "fullscreen" }),
    h("div", { class: "fleet-meta" },
      h("div", {}, h("strong", {}, first.name), h("small", { class: "muted block" }, first.location.label || first.organizationName)),
      h("div", { class: "row-actions" },
        h("a", { class: "btn small primary", href: first.location.mapsUrl, target: "_blank", rel: "noopener" }, "Open in Google Maps"),
        h("a", { class: "btn small ghost", href: "#/map" }, "All devices"))),
    h("ul", { class: "mini-list" }, devices.slice(0, 8).map((item) => h("li", {},
      h("a", { href: `#/devices/${item.id}` }, item.name), badge(item.reachability),
      h("a", { class: "small", href: item.location.mapsUrl, target: "_blank", rel: "noopener" }, "Google Maps")))));
}

function changeLine(c, staff) {
  return h("li", {},
    h("span", { class: `activity-dot ${c.status === "offline" ? "bad" : "ok"}` }),
    h("div", { class: "grow" },
      h("a", { href: `#/devices/${c.deviceId}` }, h("strong", {}, c.deviceName), ` ${c.status === "offline" ? "went offline" : "came online"}`, staff && c.organizationName ? h("span", { class: "muted" }, ` · ${c.organizationName}`) : null),
      h("small", { class: "muted block" }, fmtRelative(c.at))));
}

export function staffDashboard(main, d) {
  const admin = state.me.role === "admin";
  const healthItems = Object.values(d.health || {});
  const healthyCount = healthItems.filter((item) => item.status === "ok").length;
  const healthPercent = healthItems.length ? Math.round((healthyCount / healthItems.length) * 100) : null;
  const healthTone = healthPercent === null ? "warn" : healthPercent >= 95 ? "ok" : healthPercent >= 70 ? "warn" : "bad";
  const dateText = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "Africa/Kampala" }).format(new Date());
  const timeText = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Kampala" }).format(new Date());
  const kpis = h("div", { class: "kpis" },
    kpi("Total devices", d.devices.total || 0, { iconName: "device", tone: "info", hint: `${d.devices.onMap || 0} with a reported position`, href: "#/devices" }),
    kpi("Online", d.devices.online || 0, { iconName: "check", tone: "ok", hint: `${d.devices.total ? Math.round(((d.devices.online || 0) / d.devices.total) * 100) : 0}% of managed devices`, href: "#/devices?reachability=online", meter: d.devices.total ? (d.devices.online || 0) / d.devices.total : 0 }),
    kpi("Offline", d.devices.offline || 0, { iconName: "alert", tone: d.devices.offline ? "bad" : "ok", hint: `${d.devices.unknown || 0} not checked`, href: "#/devices?reachability=offline" }),
    kpi("Open tickets", d.tickets.open || 0, { iconName: "ticket", tone: d.tickets.urgent ? "bad" : "info", hint: `${d.tickets.unassigned || 0} unassigned · ${d.tickets.urgent || 0} urgent`, href: "#/tickets" }),
    admin
      ? kpi("Revenue (UGX)", money(d.finance.verifiedThisMonth), { iconName: "money", tone: "accent", hint: `${money(d.finance.pendingAmount)} pending verification`, href: "#/billing" })
      : kpi("Linked & consented", d.devices.remoteReady || 0, { iconName: "remote", tone: d.devices.remoteReady ? "ok" : "warn", hint: "Remote Desk verifies live agent readiness", href: "#/remote" }),
    kpi("System health", healthPercent === null ? "No data" : `${healthPercent}%`, { iconName: "shield", tone: healthTone, hint: healthItems.length ? `${healthyCount} of ${healthItems.length} tracked services healthy` : "No health checks reported", href: "#/settings?tab=system", meter: healthPercent === null ? null : healthPercent / 100 }),
  );

  const sections = [
    h("section", { class: "dash-hero" },
      h("div", { class: "hero-copy" }, h("p", { class: "eyebrow" }, "OSVIA BUSINESS CARE"), h("h1", {}, `Good ${greeting()}, ${state.me.name}!`),
        h("p", {}, "Live overview of managed devices, support tickets, service checks and business operations.")),
      h("div", { class: "hero-date" }, icon("calendar"), h("div", {}, h("strong", {}, dateText), h("span", {}, timeText)), button("", () => loadDashboard(main), { kind: "hero-refresh icon-only", iconName: "refresh", title: "Refresh live dashboard" })),
      h("div", { class: "hero-rack", "aria-hidden": "true" }, h("div", { class: "rack-stack" }, [0, 1, 2].map(() => h("div", { class: "rack-unit" }, h("i"), h("span"), h("span")))), h("span", { class: "rack-check" }, icon("check")))),
    kpis,
    h("div", { class: "dashboard-top" },
      card("Analytics Overview", trendChart(d.trend), { cls: "analytics-panel", actions: h("span", { class: "period-pill" }, "Last 14 days") }),
      systemHealthCard(d.health),
      quickActions(main)),
    h("div", { class: "dashboard-middle" },
      card("Recent Activities", admin && d.activity?.length ? activityFeed(d.activity) : (d.statusChanges?.length ? h("ul", { class: "activity" }, d.statusChanges.map((c) => changeLine(c, true))) : empty("No recent activity recorded yet")), { actions: admin ? h("a", { href: "#/audit", class: "link" }, "View audit log") : null }),
      card("Open Tickets by Priority", priorityDonut(d.byPriority), { actions: h("a", { href: "#/tickets", class: "link" }, "View tickets") }),
      serviceStatusCard(d),
      card("Device Status Changes", d.statusChanges?.length ? h("ul", { class: "activity" }, d.statusChanges.slice(0, 4).map((c) => changeLine(c, true))) : empty("No status changes recorded", "Device checks update this panel when a state changes.")),
      serverMetricsCard()),
    h("div", { class: "dashboard-bottom" },
      aheadCard(d.ahead, "Upcoming Events"),
      deviceDiscoveryCard(d),
      currentAlertsCard(d, admin),
      remoteSecurityCard(d)),
  ];
  clear(main, h("div", { class: "staff-dashboard" }, sections));
}

function renderCheck(data) {
  const verdict = data.readiness || { state: "watch", headline: data.notice, steps: [] };
  const tiles = [
    ...data.ports.map((item) => h("div", { class: `diag-item ${item.open ? "ok" : "bad"}` }, h("strong", {}, item.name), h("span", {}, item.open ? `Open · ${item.port}` : `Closed · ${item.port}`))),
  ];
  const links = [
    ...(data.devices || []).map((item) => h("a", { href: `#/devices/${item.id}` }, item.organizationName ? `${item.name} · ${item.organizationName}` : item.name)),
    ...(data.monitors || []).map((item) => h("a", { href: `#/monitoring/${item.id}` }, item.name)),
  ];
  return h("div", { class: "diag" },
    h("div", { class: `readiness ${verdict.state}` }, h("div", {}, h("strong", {}, verdict.state === "go" ? "Go" : verdict.state === "stop" ? "Stop" : "Watch"), h("span", {}, verdict.headline))),
    h("div", { class: "diag-grid" }, (verdict.steps || []).map((step) => h("div", { class: `diag-item ${step.ok ? "ok" : "bad"}` }, h("strong", {}, step.name), h("span", {}, step.detail)))),
    tiles.length ? h("div", { class: "diag-grid" }, tiles) : null,
    h("p", { class: "muted small" }, `${data.notice} Checked ${data.host}.`),
    links.length ? h("p", { class: "small" }, "Already in the portal: ", links.flatMap((link, index) => (index ? [", ", link] : [link]))) : null);
}

function aheadCard(items, title = "Upcoming events & deadlines") {
  const body = items?.length
    ? h("ul", { class: "ahead-list" }, items.map((item) => h("li", {},
      h("a", { href: item.href },
        h("span", { class: item.overdue ? "ahead-when bad" : "ahead-when" }, item.overdue ? "Overdue" : fmtRelative(item.at)),
        h("span", { class: "grow" }, h("strong", { class: "block" }, item.title), h("small", { class: "muted" }, item.detail))))))
    : h("p", { class: "muted" }, "Nothing dated to fail in the next 45 days. Reply targets, warranties, maintenance, renewals, and invoices show up here as soon as they are set.");
  return card(title, body);
}

function checkTool() {
  const input = h("input", { type: "text", maxlength: 253, placeholder: "osviatech.com or 192.168.1.8", "aria-label": "Computer or website to check", autocomplete: "off", spellcheck: "false" });
  const result = h("div", { class: "check-result" });
  const submit = button("Check", null, { kind: "primary", type: "submit", iconName: "pulse" });
  const form = h("form", { class: "check-form", onsubmit: async (event) => {
    event.preventDefault();
    submit.disabled = true;
    clear(result, h("p", { class: "muted small" }, "Checking from the OSVIA server…"));
    try {
      clear(result, renderCheck(await api("POST", "/api/tools/check", { host: input.value })));
    } catch (error) {
      clear(result, h("p", { class: "form-error", role: "alert" }, error.message));
    } finally {
      submit.disabled = false;
    }
  } }, input, submit);
  return card("Check a computer or website", [
    h("p", { class: "muted small" }, "The check walks the real path: name, reach, door, certificate, then the page. A certificate inside 14 days is a watch, not a surprise later."),
    form,
    result,
  ]);
}

function bizItem(title, value, href, tone = "") {
  return h("a", { class: `biz-item ${tone}`, href }, h("dt", {}, title), h("dd", {}, value));
}

export function securitySetupPage(main) {
  const steps = h("ol", { class: "setup-steps" },
    h("li", {}, h("strong", {}, "Install an authenticator app"), h("span", { class: "muted" }, " such as Google Authenticator, Microsoft Authenticator or Authy on your phone.")),
    h("li", {}, h("strong", {}, "Add the setup key"), h("span", { class: "muted" }, " shown below as a time-based account.")),
    h("li", {}, h("strong", {}, "Enter the 6-digit code"), h("span", { class: "muted" }, " to unlock the dashboard and all staff tools.")));
  const area = h("div", { class: "setup-area" });
  const startBtn = button("Start setup", async () => {
    const start = await api("POST", "/api/me/mfa/start");
    const code = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 6, placeholder: "123456", "aria-label": "6-digit code", class: "code-input" });
    const error = h("p", { class: "form-error", role: "alert" });
    const form = h("form", { class: "setup-form", onsubmit: async (event) => {
      event.preventDefault();
      error.textContent = "";
      try {
        await api("POST", "/api/me/mfa/confirm", { code: code.value.trim() });
        toast("Two-factor authentication is on. Welcome to your dashboard.");
        location.hash = "#/dashboard";
        location.reload();
      } catch (err) {
        error.textContent = err.message;
      }
    } }, code, button("Turn on and continue", null, { kind: "primary", type: "submit", iconName: "check" }), error);
    clear(area,
      h("p", { class: "muted small" }, "Setup key"),
      h("div", { class: "secret-key mono" }, start.secret.replace(/(.{4})/g, "$1 ").trim()),
      h("p", { class: "small" }, "On a phone with the app installed you can also ", h("a", { href: start.otpauth }, "open this link"), " to add it."),
      form);
    code.focus();
  }, { kind: "primary", iconName: "shield" });
  area.append(startBtn);
  clear(main,
    h("div", { class: "security-gate" },
      h("div", { class: "gate-icon" }, icon("lock")),
      h("h1", {}, `Welcome, ${state.me.name.split(" ")[0]}. Secure your account first`),
      h("p", { class: "muted" }, "OSVIA staff accounts can reach every customer's tickets, devices and billing, so two-factor authentication is required before the dashboard opens. It takes about a minute."),
      card(null, [steps, area])));
}

function customerAttention(d) {
  const items = [
    [d.tickets.waitingOnYou, "Waiting on your reply", "warn", "#/tickets?status=pending_customer", "clock"],
    [d.tickets.resolved, "Resolved — confirm they are fixed", "info", "#/tickets?status=resolved", "check"],
    [d.devices.offline, "Devices offline", "bad", "#/devices?reachability=offline", "device"],
    [d.incidentsOpen, "Open incidents", "bad", "#/status", "alert"],
    [(d.monitors || []).filter((m) => m.status === "down").length, "Websites down", "bad", "#/status", "pulse"],
  ];
  if (d.billing) {
    items.push(
      [d.billing.overdue, "Overdue invoices", "bad", "#/billing", "money"],
      [d.billing.unpaid, "Unpaid invoices", "warn", "#/billing", "money"],
    );
  }
  return items.filter(([count]) => count > 0);
}

export function customerDashboard(main, d, actions) {
  const org = d.organization;
  const offline = d.devices.offline || 0;
  const items = customerAttention(d);
  const banners = [];
  if (org.status === "pending") banners.push(h("div", { class: "banner warn" }, h("strong", {}, "OSVIA is reviewing your registration."), " You can explore the portal. Support requests open once your organization is approved."));
  if (org.subscriptionStatus === "past_due") banners.push(h("div", { class: "banner bad" }, h("strong", {}, "Your renewal is overdue."), " Pay the open invoice to keep full service. ", isRole("customer_admin") ? h("a", { href: "#/billing" }, "View billing") : null));
  if (d.onboardingIncomplete) banners.push(h("div", { class: "banner info" }, h("strong", {}, "Finish setting up."), " Follow the checklist to get full support. ", h("a", { href: "#/organization" }, "Open checklist")));
  if (d.windows?.length) banners.push(...d.windows.map((w) => h("div", { class: "banner info" }, icon("calendar"), h("strong", {}, ` Planned maintenance: ${w.title}`), ` from ${fmtDateTime(w.startsAt)} to ${fmtDateTime(w.endsAt)}.`)));
  const attention = items.length
    ? h("section", { class: "attention", "aria-label": "Needs attention" }, h("h2", {}, "Needs attention"),
      h("div", { class: "attention-list" }, items.map(([count, text, tone, href, iconName]) => h("a", { class: `attention-item ${tone}`, href }, icon(iconName), h("span", { class: "attention-count" }, count), h("span", {}, text)))))
    : h("section", { class: "attention clear-state" }, h("span", { class: "kpi-icon ok" }, icon("check")), h("div", {}, h("strong", {}, "All clear"), h("p", { class: "muted small" }, "Your devices and websites are answering checks. Nothing is waiting on you.")));
  clear(main,
    h("div", { class: "dash-hero" },
      h("div", {}, h("p", { class: "eyebrow" }, todayLine()), h("h1", {}, org.name),
        h("p", { class: "muted" }, `${org.planName ? `${org.planName} plan` : "No plan yet"} · ${label(org.subscriptionStatus)}${org.renewalDate ? ` · renews ${fmtDate(org.renewalDate)}` : ""} · device checks every 15 seconds · websites every 5 minutes`)),
      h("div", { class: "page-actions" }, button("Refresh", () => loadDashboard(main), { kind: "ghost", iconName: "refresh" }), org.status === "active" ? actions : [])),
    banners,
    attention,
    aheadCard(d.ahead),
    checkTool(),
    h("div", { class: "kpis" },
      kpi("Devices online", `${d.devices.online || 0} / ${d.devices.total || 0}`, {
        iconName: "device", tone: offline ? "bad" : "ok", href: "#/devices",
        meter: d.devices.total ? (d.devices.online || 0) / d.devices.total : 0,
        hint: offline ? `${offline} offline now` : "All checked devices are answering",
      }),
      kpi("Open tickets", d.tickets.open, { iconName: "ticket", tone: d.tickets.waitingOnYou ? "warn" : "info", hint: `${d.tickets.waitingOnYou} waiting on you`, href: "#/tickets" }),
      kpi("Websites", d.monitors?.length ? `${d.monitors.filter((m) => m.status === "up").length} / ${d.monitors.length} up` : "—", {
        iconName: "pulse", tone: (d.monitors || []).some((m) => m.status === "down") ? "bad" : "ok", href: "#/status",
        hint: d.monitors?.length ? "Last 24 hours" : "Add a website under Websites & status",
      }),
      kpi("Open incidents", d.incidentsOpen, { iconName: "alert", tone: d.incidentsOpen ? "bad" : "ok", href: "#/status" }),
      d.billing ? kpi("Unpaid invoices", d.billing.unpaid, { iconName: "money", tone: d.billing.overdue ? "bad" : "", hint: d.billing.pending ? `${d.billing.pending} payment(s) being verified` : "", href: "#/billing" }) : null),
    card(isRole("customer_user") ? "My devices" : "Your devices", d.liveDevices?.length ? h("div", { class: "device-grid" }, d.liveDevices.map(deviceTile)) : empty("No devices yet", isRole("customer_admin") ? "Add the computers OSVIA looks after so you can see when they go offline." : "Ask your administrator to assign devices to you."), { actions: h("a", { href: "#/devices", class: "link" }, "All devices") }),
    remoteConsentCard(d),
    d.monitors?.length ? card("Websites", h("div", { class: "site-grid" }, d.monitors.map((m) => h("a", { class: `site-card ${m.status}`, href: `#/monitoring/${m.id}`, title: `Website details: ${m.name}`, "aria-label": `Website details: ${m.name}` },
      h("div", { class: "site-top" }, h("strong", {}, m.name), badge(m.status)),
      h("div", { class: "site-stats" },
        h("span", {}, h("strong", {}, m.uptimePercent === null ? "No data" : `${m.uptimePercent}%`), h("small", { class: "muted block" }, "uptime 24 h")),
        h("span", {}, h("strong", {}, m.lastResponseMs != null ? `${m.lastResponseMs} ms` : "—"), h("small", { class: "muted block" }, "response")),
        h("span", {}, h("strong", {}, m.lastCheckedAt ? fmtRelative(m.lastCheckedAt) : "never"), h("small", { class: "muted block" }, "last check")))))), { actions: h("a", { href: "#/status", class: "link" }, "Open status") }) : null,
    h("div", { class: "dash-grid" },
      card("Recent requests", ticketList(d.recentTickets), { cls: "span-2", actions: h("a", { href: "#/tickets", class: "link" }, "View all") }),
      card("What just changed", d.statusChanges?.length ? h("ul", { class: "activity" }, d.statusChanges.map((c) => changeLine(c, false))) : empty("Waiting for the first check", "When a machine goes off or comes back on, it appears here immediately."))),
    d.recentIncidents?.length ? card("Incidents", h("ul", { class: "mini-list" }, d.recentIncidents.map((i) => h("li", {}, h("a", { href: `#/incidents/${i.id}`, title: `Incident details: ${i.title}`, "aria-label": `Incident details: ${i.title}` }, h("span", { class: "grow" }, i.title), badge(i.status === "open" ? "down" : "resolved", i.status === "open" ? "Ongoing" : "Resolved"), h("small", { class: "muted" }, fmtRelative(i.startedAt))))))) : null,
    d.upcomingMaintenance?.length ? card("Upcoming maintenance", h("ul", { class: "mini-list" }, d.upcomingMaintenance.map((m) => h("li", {}, h("span", { class: "grow" }, m.title), h("span", { class: "muted" }, fmtDate(m.nextDue)))))) : null,
    state.config.escalation ? card("Urgent problem?", h("p", {}, state.config.escalation, state.config.supportPhone ? h("strong", {}, ` Support line: ${state.config.supportPhone}`) : null), { cls: "subtle" }) : null,
  );
}

export async function loadDashboard(main) {
  if (isRole("admin", "technician") && state.mustEnrollMfa) {
    securitySetupPage(main);
    return;
  }
  const actions = [button("New ticket", async () => {
    const { newTicketDialog } = await import("./pages-main.js");
    await newTicketDialog(() => loadDashboard(main));
  }, { kind: "primary", iconName: "plus" })];
  try {
    const d = await api("GET", "/api/dashboard");
    if (isRole("admin", "technician")) staffDashboard(main, d, actions);
    else customerDashboard(main, d, actions);
  } catch (error) {
    clear(main, errorBox(error, () => loadDashboard(main)));
  }
}
