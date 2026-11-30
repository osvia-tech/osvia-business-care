import {
  api, ASSET_TYPES, badge, button, card, clear, CONDITIONS, copyLinkButton, currentQuery, dataTable, definitionList, dialog, download, empty, enumOptions, errorBox, fmtDate,
  fmtDateTime, fmtRelative, formDialog, h, isRole, isStaff, label, OPERATIONAL, orgOptions, pageHeader, skeleton, staffOptions, state, stat, toast,
} from "./core.js";
import { historyCard, withReason } from "./history.js";

async function orgUsers(organizationId) {
  if (!organizationId) return [];
  if (isRole("customer_user")) return [];
  const data = await api("GET", `/api/users?limit=100${isStaff() ? `&organizationId=${organizationId}` : ""}`);
  return data.items.filter((u) => u.active).map((u) => [String(u.id), u.name]);
}

function reachability(d) {
  const source = d.source === "meshcentral" ? "MeshCentral agent" : d.lastChecked ? "OSVIA server check" : "No check yet";
  const freshness = d.statusFreshness === "stale" ? "Stale result" : d.statusFreshness === "fresh" ? "Recent check" : "Not checked";
  return h("span", { class: "inline-flex", title: `${source}; ${freshness}` }, badge(d.reachability), d.statusFreshness === "stale" ? badge("stale", "Stale") : null, h("small", { class: "muted" }, d.source === "meshcentral" ? "agent" : d.lastChecked ? "check" : "—"));
}

export function devicesPage(main, query) {
  const staff = isStaff();
  const canAdd = staff || isRole("customer_admin");
  const filters = [
    { name: "reachability", label: "Status", value: query.get("reachability") || "", options: [["", "Any status"], ["online", "Online"], ["offline", "Offline"], ["unknown", "Not checked"]] },
    { name: "assetType", label: "Type", value: "", options: enumOptions(ASSET_TYPES, "Any type") },
    { name: "warranty", label: "Warranty", value: "", options: [["", "Any warranty"], ["expiring", "Ends within 60 days"]] },
    { name: "archived", label: "Archived", value: "", options: [["", "In use"], ["1", "Archived"]] },
  ];
  const toolbar = [
    button("Export CSV", () => download(`/api/devices/export.csv?${new URLSearchParams(table.params)}`), { kind: "ghost", iconName: "download" }),
    staff ? button("Map", () => { location.hash = "#/map"; }, { kind: "ghost", iconName: "map" }) : null,
    staff ? button("Sync MeshCentral", async () => {
      const r = await api("POST", "/api/integrations/meshcentral/sync");
      if (r.status === "not_configured") toast("MeshCentral is not configured on this server.", "error");
      else if (r.status === "error") toast(`Sync finished with errors: ${(r.errors || []).slice(0, 1).join(" ")}`, "error");
      else toast(`MeshCentral sync: ${r.created} new, ${r.updated} updated.`);
      table.refresh();
    }, { kind: "ghost", iconName: "refresh" }) : null,
  ];
  const table = dataTable({
    columns: [
      { label: "Device", sort: "name", render: (d) => h("div", {}, h("strong", {}, d.name, staff && d.hasLocation ? h("span", { class: "muted", title: "On the map" }, " · map") : null), h("small", { class: "muted block" }, [staff ? d.organizationName : null, d.assetTag ? `Tag ${d.assetTag}` : null].filter(Boolean).join(" · "))) },
      { label: "Type", render: (d) => label(d.assetType) },
      { label: "Assigned to", render: (d) => d.assignedUserName || h("span", { class: "muted" }, "—") },
      { label: "Status", sort: "status", render: reachability },
      { label: "Last checked", sort: "checked", render: (d) => (d.lastChecked ? fmtRelative(d.lastChecked) : "—") },
      { label: "Warranty", sort: "warranty", render: (d) => (d.warrantyExpiry ? h("span", { class: d.warrantyExpiry < new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10) ? "text-warn" : "" }, fmtDate(d.warrantyExpiry)) : "—") },
      { label: "Remote consent", render: (d) => (d.consentAt ? badge("ok", "Given") : badge("muted", "Not given")) },
    ],
    filters,
    toolbar,
    defaultSort: { key: "name", dir: "asc" },
    searchPlaceholder: "Name, serial, tag or model",
    load: (q) => api("GET", `/api/devices?${q}`),
    rowHref: (d) => `#/devices/${d.id}`,
    emptyText: "No devices yet. Add the computers and equipment OSVIA looks after.",
  });
  clear(main, pageHeader(isRole("customer_user") ? "My devices" : "Devices and assets", "Status is the latest OSVIA network response or MeshCentral agent check-in. Stale and unchecked results are identified separately; no response is not a hardware diagnosis.", canAdd ? [button("Add device", () => deviceDialog(null, () => table.refresh()), { kind: "primary", iconName: "plus" })] : []), table.el);
}

async function deviceDialog(device, onDone) {
  const staff = isStaff();
  const orgId = device?.organizationId || state.me.organizationId;
  const fields = [];
  if (staff && !device) fields.push({ name: "organizationId", label: "Organization", type: "select", required: true, options: await orgOptions() });
  fields.push(
    { name: "name", label: "Device name", required: true, max: 120, value: device?.name, placeholder: "e.g. RECEPTION-PC" },
    { name: "assetType", label: "Type", type: "select", options: enumOptions(ASSET_TYPES), value: device?.assetType || "computer" },
    { name: "manufacturer", label: "Manufacturer", max: 120, value: device?.manufacturer },
    { name: "model", label: "Model", max: 120, value: device?.model },
    { name: "serialNumber", label: "Serial number", max: 120, value: device?.serialNumber },
    { name: "assetTag", label: "Asset tag", max: 60, value: device?.assetTag, help: "Unique within the organization." },
    { name: "operatingSystem", label: "Operating system", max: 120, value: device?.operatingSystem },
  );
  const users = device || !staff ? await orgUsers(orgId) : [];
  if (users.length) fields.push({ name: "assignedUserId", label: "Assigned to", type: "select", options: [["", "Nobody"], ...users], value: device?.assignedUserId ? String(device.assignedUserId) : "" });
  fields.push(
    { name: "installDate", label: "Install date", type: "date", value: device?.installDate },
    { name: "warrantyExpiry", label: "Warranty expiry", type: "date", value: device?.warrantyExpiry },
    { name: "condition", label: "Condition", type: "select", options: enumOptions(CONDITIONS), value: device?.condition || "unknown" },
    { name: "operationalStatus", label: "In use", type: "select", options: enumOptions(OPERATIONAL), value: device?.operationalStatus || "in_service" },
    { name: "hardwareNotes", label: "Hardware notes", type: "textarea", rows: 2, max: 2000, value: device?.hardwareNotes, full: true, help: "RAM, disk, peripherals. Never store passwords here." },
    { name: "notes", label: "Notes", type: "textarea", rows: 2, max: 2000, value: device?.notes, full: true },
  );
  if (staff) {
    fields.push(
      { type: "heading", label: "Status check (OSVIA staff only)" },
      { name: "address", label: "IP address or host name", max: 253, value: device?.address, help: "Reachable from the OSVIA server. Leave empty if MeshCentral reports status." },
      { name: "checkPort", label: "TCP port to check", type: "number", min: 1, maxValue: 65535, value: device?.checkPort ?? "", help: "Optional. Without a port, ping and port 445 are tried." },
      { name: "meshNodeId", label: "MeshCentral node id", max: 200, value: device?.meshNodeId, help: "Paste node//… from MeshCentral if this PC already has an agent. Leave empty and sync the organization group when MeshCentral is configured." },
      { type: "note", label: "With an address, OSVIA checks immediately and schedules background checks every 15 seconds (a check may take longer). A no-response result is not a hardware diagnosis. Without an address or synced MeshCentral agent, the asset is registered but not yet monitored." },
    );
  }
  formDialog(device ? `Edit ${device.name}` : "Add device", fields, async (values, close) => {
    const body = { ...values };
    if (body.organizationId) body.organizationId = Number(body.organizationId);
    if ("assignedUserId" in body) body.assignedUserId = body.assignedUserId ? Number(body.assignedUserId) : null;
    if (!staff) {
      delete body.address;
      delete body.checkPort;
    }
    const res = device ? await api("PATCH", `/api/devices/${device.id}`, body) : await api("POST", "/api/devices", body);
    close();
    if (device) toast("Device saved.");
    else if (res.device.source === "meshcentral") toast("Device added. Sync MeshCentral to verify the agent's current connection state.");
    else if (res.device.lastChecked && res.device.reachability === "offline") toast("Device added, but the OSVIA server received no response to its initial check. Check the address, route, or firewall; this is not a hardware diagnosis.", "error");
    else if (res.device.lastChecked) toast("Device added. The OSVIA server received a response to its initial network check.");
    else if (res.device.address) toast("Device added and saved, but the initial check did not complete. Use Check now to retry.");
    else toast("Device added, but it is not monitored yet. Add an address reachable from OSVIA or link an installed MeshCentral agent and sync.");
    onDone?.(res.device);
  }, { wide: true, submitLabel: device ? "Save" : "Add device" });
}

const MESH_INVENTORY_LABELS = {
  reportedName: "Reported name", host: "Host", agentBuild: "Agent build", agentPlatform: "Agent platform", osDescription: "OS description",
  powerState: "Power state", machineType: "Machine type", domain: "Domain", groupName: "MeshCentral group",
  meshId: "Mesh ID", firstConnect: "First connected", lastBootUptime: "Last boot", defaultRouteIp: "Default route IP",
  serialNumber: "Serial number", manufacturer: "Manufacturer", model: "Model", cpu: "Processor", architecture: "Architecture",
  kernel: "Kernel", biosVersion: "BIOS version", tags: "Tags",
};

function meshInventoryCard(inventory) {
  if (!inventory || !Object.keys(inventory).length) return null;
  const rows = Object.entries(inventory).map(([key, value]) => {
    let shown = Array.isArray(value) ? value.join(", ") : String(value ?? "");
    if (/^(firstConnect|lastBootUptime)$/.test(key) && shown && Number.isFinite(Date.parse(shown))) shown = fmtDateTime(shown);
    return [MESH_INVENTORY_LABELS[key] || label(key), shown || "—"];
  });
  return card("MeshCentral inventory", [definitionList(rows), h("p", { class: "muted small" }, "Read-only facts reported by MeshCentral. This is not live CPU, memory, disk or network-throughput telemetry.")], { cls: "subtle" });
}

function healthValue(value, suffix = "") {
  return value === null || value === undefined ? "Not reported" : `${value}${suffix}`;
}

function telemetryCard(telemetry) {
  if (!telemetry) return null;
  const services = telemetry.services?.length
    ? telemetry.services.map((service) => `${service.name}: ${service.status}`).join(" · ")
    : "Not reported";
  return card("Device health", [
    definitionList([
      ["Reported at", telemetry.observedAt ? fmtDateTime(telemetry.observedAt) : "Not reported"],
      ["Source", telemetry.source || "Not reported"],
      ["CPU usage", healthValue(telemetry.cpuPercent, "%")],
      ["Memory usage", healthValue(telemetry.memoryPercent, "%")],
      ["Disk capacity", healthValue(telemetry.diskTotalGb, " GB")],
      ["Disk free", healthValue(telemetry.diskFreeGb, " GB")],
      ["Disk usage", healthValue(telemetry.diskPercent, "%")],
      ["Important services", services],
    ]),
    h("p", { class: "muted small" }, "Values are shown only when an authorized source reported them. A blank field is not zero and is not a hardware diagnosis."),
  ], { cls: "subtle" });
}

export async function deviceDetailPage(main, id) {
  clear(main, skeleton(8));
  let data;
  try {
    data = await api("GET", `/api/devices/${id}`);
  } catch (error) {
    clear(main, pageHeader("Device"), errorBox(error, () => deviceDetailPage(main, id)));
    return;
  }
  const d = data.device;
  const staff = isStaff();
  const reload = () => deviceDetailPage(main, id);
  const actions = [copyLinkButton()];
  if ((staff || isRole("customer_admin")) && !d.archivedAt) actions.push(button("Edit", () => deviceDialog(d, reload), { kind: "ghost" }));
  if (staff && d.source !== "meshcentral" && d.address) actions.push(button("Check now", async () => {
    const r = await api("POST", `/api/devices/${d.id}/check`);
    if (r.device.reachability === "online") toast(`${r.device.name} received a response to the OSVIA server check.`);
    else toast(`${r.device.name} did not respond to the OSVIA server check. This does not confirm a hardware fault.`, "error");
    reload();
  }, { kind: "ghost", iconName: "refresh" }));
  if (staff) actions.push(button("Record health", () => formDialog("Record device health", [
    { type: "note", label: "Enter only values you have actually observed from an authorized source. Leave a field blank if it was not reported. An alert is raised when disk usage reaches 90% or free space falls to 10 GB or less." },
    { name: "source", label: "Source", type: "select", options: [["manual", "Manually verified"], ["agent_api", "Agent API"], ["import", "Trusted import"]], value: "manual" },
    { name: "observedAt", label: "Observed at (ISO)", value: new Date().toISOString() },
    { name: "cpuPercent", label: "CPU usage %", type: "number", min: 0, max: 100, step: "0.1" },
    { name: "memoryPercent", label: "Memory usage %", type: "number", min: 0, max: 100, step: "0.1" },
    { name: "diskTotalGb", label: "Disk capacity (GB)", type: "number", min: 0, step: "0.1" },
    { name: "diskFreeGb", label: "Disk free (GB)", type: "number", min: 0, step: "0.1" },
    { name: "diskPercent", label: "Disk usage %", type: "number", min: 0, max: 100, step: "0.1" },
  ], async (values, close) => {
    await api("POST", `/api/devices/${d.id}/telemetry`, values);
    close();
    toast("Health readings recorded.");
    reload();
  }, { submitLabel: "Record readings", wide: true }), { kind: "ghost", iconName: "monitor" }));
  if (staff && d.managed) actions.push(button("Remote session", () => remoteDialog(d), { kind: "primary", iconName: "remote", disabled: !d.consentAt, title: d.consentAt ? null : "The customer has not given consent" }));
  if (staff) actions.push(button("Remote Desk", () => { location.hash = "#/remote"; }, { kind: "ghost", iconName: "monitor" }));
  if ((isRole("admin") || isRole("customer_admin")) && !d.archivedAt) {
    actions.push(d.consentAt
      ? button("Withdraw remote consent", () => withReason("Withdraw consent", "OSVIA will no longer be able to start remote sessions on this device from the portal.", async (reason) => {
        await api("POST", `/api/devices/${d.id}/consent/revoke`, { reason });
        toast("Consent withdrawn.");
        reload();
      }, { submitLabel: "Withdraw consent" }), { kind: "ghost" })
      : button("Allow remote support", () => formDialog("Allow remote support", [
        { type: "note", label: "OSVIA technicians may connect to this device through MeshCentral to help you. Each session is recorded here with the technician and the reason, and you receive a notification. You can withdraw consent at any time." },
        { name: "confirm", label: "I am authorized to allow remote support on this device", type: "checkbox" },
      ], async (values, close) => {
        await api("POST", `/api/devices/${d.id}/consent`, { confirm: values.confirm });
        close();
        toast("Consent recorded.");
        reload();
      }, { submitLabel: "Record consent" }), { kind: "primary" }));
  }
  if ((staff || isRole("customer_admin")) && !d.archivedAt) actions.push(button("Archive", () => withReason("Archive device", `${d.name} will be marked retired and hidden from active lists. Its history is kept.`, async (reason) => {
    await api("POST", `/api/devices/${d.id}/archive`, { reason });
    toast("Device archived.");
    reload();
  }, { submitLabel: "Archive", placeholder: "e.g. Replaced by a new laptop" }), { kind: "ghost danger-text" }));

  clear(main,
    h("a", { href: "#/devices", class: "back" }, "← All devices"),
    pageHeader(d.name, [staff ? d.organizationName : null, label(d.assetType), d.archivedAt ? "Archived" : null].filter(Boolean).join(" · "), actions),
    h("div", { class: "detail" },
      h("div", { class: "detail-main" },
        staff ? troubleshootCard(d, data, reload) : null,
        card("Asset", definitionList([
          ["Manufacturer", d.manufacturer], ["Model", d.model], ["Serial number", d.serialNumber], ["Asset tag", d.assetTag],
          ["Operating system", d.operatingSystem], ["Assigned to", d.assignedUserName], ["Install date", fmtDate(d.installDate)],
          ["Warranty expiry", fmtDate(d.warrantyExpiry)], ["Condition", label(d.condition)], ["In use", label(d.operationalStatus)],
          ["Hardware notes", d.hardwareNotes ? h("span", { class: "pre" }, d.hardwareNotes) : null], ["Notes", d.notes ? h("span", { class: "pre" }, d.notes) : null],
        ])),
        availabilityCard(d),
        staff ? locationCard(d, reload) : null,
        card("Support tickets", data.tickets.length ? h("ul", { class: "mini-list" }, data.tickets.map((t) => h("li", {}, h("a", { href: `#/tickets/${t.id}` }, h("span", { class: "mono" }, t.number), h("span", { class: "grow" }, t.title), badge(t.status))))) : empty("No tickets for this device")),
        card("Maintenance history", data.maintenance.length ? h("ul", { class: "mini-list" }, data.maintenance.map((m) => h("li", {}, h("span", { class: "muted" }, fmtDate(m.performedAt)), h("span", { class: "grow" }, m.summary), h("small", {}, m.technician)))) : empty("No maintenance recorded")),
        card("Assignment history", data.assignments.length ? h("ul", { class: "mini-list" }, data.assignments.map((a) => h("li", {}, h("span", { class: "muted" }, fmtDateTime(a.createdAt)), h("span", { class: "grow" }, `${a.userName}${a.note ? ` · ${a.note}` : ""}`), h("small", {}, `by ${a.byName}`)))) : empty("Never assigned"))),
      h("aside", { class: "detail-side" },
        card("Status", definitionList([
          ["Reachability", badge(d.reachability)],
          ["Status freshness", d.statusFreshness === "fresh" ? badge("ok", "Recent check") : d.statusFreshness === "stale" ? badge("stale", "Stale result") : badge("muted", "Not checked")],
          ["Source", d.source === "meshcentral" ? "MeshCentral agent" : d.lastChecked ? "Network check from the OSVIA server" : "Not monitored"],
          ["Last checked", d.lastChecked ? `${fmtDateTime(d.lastChecked)} (${fmtRelative(d.lastChecked)})` : "Never"],
          ["Last seen", d.lastSeen ? `${fmtDateTime(d.lastSeen)} (${fmtRelative(d.lastSeen)})` : "Never"],
          ["Last seen online", fmtDateTime(d.lastConnection)],
          staff ? ["Check address", d.address ? `${d.address}${d.checkPort ? `:${d.checkPort}` : ""}` : null] : null,
          staff ? ["MeshCentral node", d.meshNodeId ? h("span", { class: "mono small" }, d.meshNodeId) : "Not linked"] : null,
          ["Remote consent", d.consentAt ? `Given ${fmtDateTime(d.consentAt)}` : "Not given"],
        ])),
        telemetryCard(d.telemetry),
        staff && d.meshInventory ? meshInventoryCard(d.meshInventory) : null,
        card("Remote sessions", data.remoteSessions.length ? h("ul", { class: "mini-list" }, data.remoteSessions.map((r) => h("li", { class: "col" }, h("strong", {}, `${r.technician} · ${label(r.mode)}`), h("small", { class: "muted" }, fmtDateTime(r.launchedAt)), h("span", { class: "small" }, r.reason)))) : empty("No remote sessions", "Every session started from the portal is listed here."), { cls: "subtle" }))),
    historyCard("device", d.id));
}

const SOURCE_TEXT = { meshcentral: "MeshCentral agent reports", network_check: "network checks from the OSVIA server", none: "no status source" };

function lasted(minutes) {
  if (minutes === null) return "until now";
  if (minutes < 60) return `lasted ${minutes} min`;
  if (minutes < 1440) return `lasted ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `lasted ${Math.floor(minutes / 1440)} d ${Math.floor((minutes % 1440) / 60)} h`;
}

export function uptimeBars(daily, { unit = "day" } = {}) {
  const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return h("div", { class: "uptime-bars", role: "img", "aria-label": `Daily availability, oldest first` }, daily.map((d) => {
    const pct = d.uptimePercent;
    const tone = pct === null ? "none" : pct >= 99 ? "ok" : pct >= 90 ? "warn" : "bad";
    const text = pct === null ? "no data" : `${pct}%${d.coveredHours !== undefined ? ` of ${d.coveredHours} h checked` : ""}`;
    return h("span", { class: `uptime-bar ${tone}`, title: `${dayFmt.format(new Date(`${d.day}T12:00:00Z`))}: ${text}`, "aria-label": `${d.day} ${unit}: ${text}` });
  }));
}

function availabilityCard(d) {
  const body = h("div", {}, skeleton(2));
  const range = h("div", { class: "seg-toggle", role: "group", "aria-label": "Period" });
  const load = async (days) => {
    for (const b of range.children) b.classList.toggle("active", Number(b.dataset.days) === days);
    try {
      const r = await api("GET", `/api/devices/${d.id}/availability?days=${days}`);
      if (r.source === "none" && !r.changes.length) {
        clear(body, empty("Not monitored", isStaff() ? "Add an IP address or host name, or link a MeshCentral agent, to start recording availability." : "Ask OSVIA to start monitoring this device."));
        return;
      }
      const tone = r.uptimePercent === null ? "" : r.uptimePercent >= 99 ? "ok" : r.uptimePercent >= 90 ? "warn" : "bad";
      clear(body,
        h("div", { class: "avail-head" },
          h("div", {}, h("span", { class: `avail-value ${tone}` }, r.uptimePercent === null ? "No data" : `${r.uptimePercent}%`), h("span", { class: "muted small block" }, `online during checked time · last ${r.days} days`)),
          h("div", { class: "muted small right" }, `Based on ${SOURCE_TEXT[r.source]}.`, h("br"), `${r.coveragePercent}% of the period had check results.`)),
        uptimeBars(r.daily),
        h("div", { class: "uptime-legend muted small" }, h("span", {}, h("i", { class: "uptime-bar ok" }), "99% or more"), h("span", {}, h("i", { class: "uptime-bar warn" }), "90–99%"), h("span", {}, h("i", { class: "uptime-bar bad" }), "below 90%"), h("span", {}, h("i", { class: "uptime-bar none" }), "no checks")),
        r.changes.length ? h("div", {}, h("h3", { class: "subhead" }, "Status changes"), h("ul", { class: "status-changes" }, r.changes.slice(0, 15).map((c) => h("li", {},
          badge(c.status, c.status === "online" ? (c.previousStatus === "offline" ? "Responded again" : "First response") : (c.previousStatus === "online" ? "Went offline" : "No response on first check")),
          h("span", { class: "grow" }, fmtDateTime(c.at), h("small", { class: "muted" }, ` · ${lasted(c.lastedMinutes)}`)),
          h("small", { class: "muted" }, c.source === "meshcentral" ? "agent" : "check"))))) : h("p", { class: "muted small" }, "No status changes recorded yet."));
      } catch (error) {
      clear(body, errorBox(error, () => load(days)));
    }
  };
  for (const days of [7, 30, 90]) range.append(h("button", { type: "button", class: "seg-btn", dataset: { days: String(days) }, onclick: () => load(days) }, `${days} days`));
  load(30);
  return card("Availability", body, { actions: range });
}

const LOCATION_SOURCE = {
  manual: "Pinned by staff",
  gps: "Staff browser GPS",
  ip: "Approximate (public IP)",
  meshcentral: "MeshCentral-reported coordinates",
};

function locationAccuracy(loc) {
  const accuracy = Number(loc.accuracyM);
  if (loc.accuracyM != null && Number.isFinite(accuracy) && accuracy > 0) {
    return loc.source === "gps"
      ? `Reported browser accuracy radius ${Math.round(accuracy)} m (68% confidence).`
      : `Reported accuracy radius ${Math.round(accuracy)} m.`;
  }
  return loc.source === "ip" ? "Accuracy radius not supplied; area estimate is approximate." : "Accuracy not reported.";
}

function mapsFrame(loc, title) {
  return h("iframe", { class: "gmap", src: loc.embedUrl, title: title || "Google Map", loading: "lazy", referrerpolicy: "origin", allow: "fullscreen" });
}

function pinDialog(d, onDone) {
  formDialog(`Pin ${d.name} on the map`, [
    { type: "note", label: "Use coordinates from Google Maps (right-click a place), or Search place / I'm here instead." },
    { name: "lat", label: "Latitude", required: true, placeholder: "0.3476" },
    { name: "lng", label: "Longitude", required: true, placeholder: "32.5825" },
    { name: "label", label: "Place name", max: 200, placeholder: "e.g. Industrial Area, Kampala" },
  ], async (values, close) => {
    await api("POST", `/api/devices/${d.id}/location`, { lat: Number(values.lat), lng: Number(values.lng), label: values.label, source: "manual" });
    close();
    toast("Pinned on Google Maps.");
    onDone?.();
  }, { submitLabel: "Save pin" });
}

function placeDialog(d, onDone) {
  formDialog("Search a place", [
    { type: "note", label: "This looks up a public place name and pins the device there. It is not GPS from the computer." },
    { name: "place", label: "Place or address", required: true, max: 200, placeholder: "e.g. Kampala or Plot 4, Industrial Area" },
  ], async (values, close) => {
    await api("POST", `/api/devices/${d.id}/locate`, { place: values.place });
    close();
    toast("Place saved on the map.");
    onDone?.();
  }, { submitLabel: "Find and pin" });
}

async function locateFromIp(d, onDone) {
  const r = await api("POST", `/api/devices/${d.id}/locate`, {});
  toast(r.notice || "Public-IP area saved on the map.");
  onDone?.();
}

function hereNow(d, onDone) {
  if (!navigator.geolocation) {
    toast("This browser cannot share a location.", "error");
    return;
  }
  navigator.geolocation.getCurrentPosition(async (pos) => {
    try {
      await api("POST", `/api/devices/${d.id}/location`, {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        source: "gps",
        accuracyM: Number.isFinite(pos.coords.accuracy) && pos.coords.accuracy > 0 ? Math.round(pos.coords.accuracy) : null,
        label: "Staff browser position",
      });
      toast("Saved the current position of this staff browser to the device record.");
      onDone?.();
    } catch (error) {
      toast(error.message, "error");
    }
  }, () => toast("Location permission was denied or unavailable.", "error"), { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
}

function locationCard(d, reload) {
  const body = h("div", { class: "loc-body" }, skeleton(2));
  const load = async () => {
    try {
      const r = await api("GET", `/api/devices/${d.id}/location`);
      const loc = r.location;
      const locationNote = h("p", { class: "muted small" }, "“I'm here” records this staff browser's location after permission; it does not read the remote computer's GPS. Location is separate from device reachability.");
      const actions = h("div", { class: "row-actions wrap" },
        button("Pin on map", () => pinDialog(d, reload), { kind: "ghost small" }),
        button("Search place", () => placeDialog(d, reload), { kind: "ghost small" }),
        button("Find public IP", () => locateFromIp(d, reload), { kind: "ghost small" }),
        button("I'm here", () => hereNow(d, reload), { kind: "ghost small" }),
        loc?.mapsUrl ? h("a", { class: "btn small primary", href: loc.mapsUrl, target: "_blank", rel: "noopener" }, "Open in Google Maps") : null,
        r.pathUrl ? h("a", { class: "btn small ghost", href: r.pathUrl, target: "_blank", rel: "noopener" }, "Movement path") : null);
      if (!loc) {
        clear(body, locationNote, h("p", { class: "muted" }, "No map position yet. Detect devices on the Map page to read MeshCentral-reported coordinates or a public-IP area. A typical office PC does not send its GPS."), actions);
        return;
      }
      clear(body,
        mapsFrame(loc, `Google Map of ${d.name}`),
        locationNote,
        h("p", { class: "muted small" }, `${LOCATION_SOURCE[loc.source] || loc.source}${loc.label ? ` · ${loc.label}` : ""} · ${fmtDateTime(loc.at)} · ${locationAccuracy(loc)}${loc.source === "ip" ? " City-level only — not the room the computer sits in." : ""}`),
        actions,
        r.items.length ? h("ul", { class: "mini-list loc-hist" }, r.items.map((e) => h("li", {},
          h("a", { href: e.mapsUrl, target: "_blank", rel: "noopener" }, e.label || `${e.lat}, ${e.lng}`),
          h("small", { class: "muted" }, `${LOCATION_SOURCE[e.source] || e.source} · ${locationAccuracy({ source: e.source, accuracyM: e.accuracyM })} · ${fmtRelative(e.at)} · ${e.actorName}`)))) : null);
    } catch (error) {
      clear(body, errorBox(error, load));
    }
  };
  load();
  return card("Location on Google Maps", body);
}

function renderFleet(main, data) {
  const mapHost = h("div", { class: "fleet-map" });
  const list = h("ul", { class: "fleet-list" });
  const show = (item) => {
    for (const li of list.children) li.classList.toggle("active", Number(li.dataset.id) === item.id);
    const loc = item.location;
    clear(mapHost,
      mapsFrame(loc, `Google Map of ${item.name}`),
      h("div", { class: "fleet-meta" },
        h("div", {}, h("strong", {}, item.name), h("small", { class: "muted block" }, item.organizationName),
          h("small", { class: "muted block" }, `${LOCATION_SOURCE[loc.source] || loc.source} · ${fmtDateTime(loc.at)} · ${locationAccuracy(loc)}${loc.label ? ` · ${loc.label}` : ""}`)),
        h("div", { class: "row-actions" },
          h("a", { class: "btn small primary", href: loc.mapsUrl, target: "_blank", rel: "noopener" }, "Open in Google Maps"),
          h("a", { class: "btn small ghost", href: `#/devices/${item.id}` }, "Device"))));
  };
  for (const item of data.items) {
    list.append(h("li", { dataset: { id: String(item.id) }, onclick: () => show(item) },
      h("strong", {}, item.name), badge(item.reachability),
      h("small", { class: "muted block" }, item.organizationName),
      h("small", { class: "muted block" }, item.location.label || `${item.location.lat}, ${item.location.lng}`)));
  }
  const missing = (data.missing || []).length
    ? h("div", { class: "muted small" }, `${data.missing.length} device(s) have no map position yet. MeshCentral-reported coordinates, public-IP estimates, or a staff pin/browser position are needed; a private office address is not a public map position.`)
    : null;
  const waiting = (data.missing || []).length
    ? h("ul", { class: "mini-list" }, data.missing.slice(0, 12).map((item) => h("li", {},
      h("a", { href: `#/devices/${item.id}` }, item.name), badge(item.reachability),
      h("small", { class: "muted" }, item.organizationName))))
    : null;
  clear(main,
    pageHeader("Device map", "Positions use MeshCentral-reported coordinates, public-IP area estimates, or staff pins/browser GPS. The source and any reported radius are shown; IP areas are approximate.", [
      button("Detect devices", () => mapPage(main, { force: true }), { kind: "primary", iconName: "refresh" }),
    ]),
    data.items.length
      ? h("div", { class: "fleet" }, h("aside", { class: "fleet-side" }, list), mapHost)
      : empty("Nothing on the map yet", "Detect devices to read MeshCentral-reported coordinates and public IP areas. Typical office PCs have no endpoint GPS."),
    missing, waiting);
  if (data.items[0]) show(data.items[0]);
}

export async function mapPage(main, { force = false } = {}) {
  clear(main, skeleton(6));
  try {
    let data = await api("GET", "/api/devices/map");
    if (force || !data.items.length) {
      data = await api("POST", "/api/devices/map/refresh");
      const placed = (data.mesh?.located || 0) + (data.detected?.located || 0);
      if (placed) toast(`${placed} device(s) placed on the map.`);
      else if (!data.items.length) toast("No MeshCentral GPS or public IP was available to place.", "error");
    }
    renderFleet(main, data);
  } catch (error) {
    clear(main, pageHeader("Device map"), errorBox(error, () => mapPage(main, { force: true })));
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied. Paste it in the MeshCentral terminal.");
  } catch {
    toast("Copy failed. Select the command and copy it yourself.", "error");
  }
}

function openMeshSession(url, mode) {
  dialog("Open MeshCentral", [
    h("p", {}, "The session is recorded. Press the button to open it — this click is not blocked as a pop-up."),
    h("p", { class: "muted small" }, "If MeshCentral asks you to sign in, do that once and tick Remember this device so the next session goes straight through."),
  ], {
    actions: [
      (close) => h("a", { class: "btn primary", href: url, target: "_blank", rel: "noopener", onclick: () => close() }, `Open ${label(mode)}`),
    ],
  });
}

async function launchRemote(d, mode, reason) {
  const win = window.open("about:blank", "_blank");
  try {
    const res = await api("POST", `/api/devices/${d.id}/remote`, { mode, reason });
    if (win && !win.closed) {
      win.location.replace(res.url);
      toast("Session recorded. If MeshCentral asks you to sign in, tick Remember this device.");
      return;
    }
    openMeshSession(res.url, mode);
  } catch (error) {
    if (win && !win.closed) win.close();
    throw error;
  }
}

const FINDING_LABEL = { finding: "Finding", next_step: "Next step", note: "Note" };

function findingDialog(d, onDone) {
  formDialog(`Record note on ${d.name}`, [
    { name: "kind", label: "Type", type: "select", options: [["finding", "What we found"], ["next_step", "Next step"], ["note", "Note"]] },
    { name: "body", label: "Details", type: "textarea", required: true, max: 2000, full: true, help: "Never store passwords. The history keeps who wrote this." },
  ], async (values, close) => {
    await api("POST", `/api/devices/${d.id}/findings`, values);
    close();
    toast("Note saved.");
    onDone?.();
  }, { submitLabel: "Save note" });
}

function diagnoseView(result) {
  if (!result) return null;
  return h("div", { class: "diag" },
    h("p", { class: "muted small" }, result.notice),
    h("div", { class: "diag-grid" },
      h("div", { class: `diag-item ${result.dns.ok ? "ok" : "bad"}` }, h("strong", {}, "DNS"), h("span", {}, result.dns.ok ? result.dns.address : (result.dns.error || "Failed"))),
      h("div", { class: `diag-item ${result.ping.ok ? "ok" : "bad"}` }, h("strong", {}, "Ping"), h("span", {}, result.ping.ok ? "Replies" : "No reply")),
      ...result.ports.map((p) => h("div", { class: `diag-item ${p.open ? "ok" : "bad"}` }, h("strong", {}, p.name), h("span", {}, p.open ? `Open · ${p.port}` : `Closed · ${p.port}`)))));
}

function troubleshootCard(d, data, reload) {
  const pack = data.troubleshoot || { commands: [], playbooks: [], blockers: [] };
  const diagHost = h("div");
  const remoteReady = pack.canRemote;
  const actions = h("div", { class: "row-actions wrap" },
    button("Diagnose from OSVIA", async () => {
      const result = await api("POST", `/api/devices/${d.id}/diagnose`);
      clear(diagHost, diagnoseView(result));
      toast(result.ping.ok ? "The OSVIA server can reach this address." : "The OSVIA server cannot reach this address.");
    }, { kind: "primary small", iconName: "pulse", disabled: !pack.canDiagnose, title: pack.canDiagnose ? null : "Add an address or sync MeshCentral first" }),
    button("Desktop", () => launchRemote(d, "desktop", "Remote troubleshooting — desktop"), { kind: "small", iconName: "remote", disabled: !remoteReady }),
    button("Terminal", () => launchRemote(d, "terminal", "Remote troubleshooting — terminal"), { kind: "small", disabled: !remoteReady }),
    button("Files", () => launchRemote(d, "files", "Remote troubleshooting — files"), { kind: "small", disabled: !remoteReady }),
    button("Record note", () => findingDialog(d, reload), { kind: "ghost small" }),
  );
  const blockers = pack.blockers?.length ? h("ul", { class: "checklist" }, pack.blockers.map((text) => h("li", {}, h("span", { class: "tick" }, "!"), text))) : null;
  const books = h("div", { class: "playbooks" }, (pack.playbooks || []).map((book) => h("details", { class: "playbook" },
    h("summary", {}, book.title, book.available ? h("span", { class: "muted small" }, " · ready") : null),
    h("p", { class: "muted small" }, book.when),
    h("ol", {}, book.steps.map((step) => h("li", {}, step))),
    book.mode && remoteReady ? button(`Open ${label(book.mode)}`, () => launchRemote(d, book.mode, `Troubleshooting: ${book.title}`), { kind: "small primary" }) : null)));
  const commands = h("div", { class: "cmd-list" },
    h("p", { class: "muted small" }, "Paste these in a MeshCentral terminal. They read the computer; they are not run from this portal."),
    (pack.commands || []).map((item) => h("div", { class: "cmd" },
      h("div", {}, h("strong", {}, item.title), h("code", {}, item.command)),
      button("Copy", () => copyText(item.command), { kind: "ghost small" }))));
  const notes = (data.findings || []).length
    ? h("ul", { class: "mini-list" }, data.findings.map((f) => h("li", { class: "col" },
      h("strong", {}, `${FINDING_LABEL[f.kind] || f.kind} · ${f.actorName}`),
      h("small", { class: "muted" }, fmtDateTime(f.at)),
      h("span", { class: "pre" }, f.body))))
    : h("p", { class: "muted small" }, "No troubleshooting notes yet.");
  return card("Remote troubleshooting", [actions, blockers, diagHost, books, commands, notes], { cls: "trouble-card" });
}

function linkAgentDialog(item, onDone) {
  formDialog(`Link MeshCentral agent · ${item.name}`, [
    { type: "note", label: "Copy the node id from MeshCentral (it looks like node//abc123). This does not invent a connection — the agent must already exist." },
    { name: "meshNodeId", label: "MeshCentral node id", required: true, max: 200, placeholder: "node//…" },
  ], async (values, close) => {
    await api("PATCH", `/api/devices/${item.id}`, { meshNodeId: values.meshNodeId, reason: "Linked MeshCentral agent from Remote Desk" });
    close();
    toast("Agent id saved. Open Desktop after MeshCentral is configured and the customer has given consent.");
    onDone?.();
  }, { submitLabel: "Save node id" });
}

function deskBanner(data, onRefresh) {
  const healthy = data.meshConfigured && data.meshStatus === "ok";
  const offline = data.items.filter((item) => item.managed && (item.reachability !== "online" || !item.agentFresh)).length;
  const steps = [
    [healthy, "Portal connection", healthy ? "MeshCentral is configured and its latest health check is successful." : data.meshConfigured ? `Connection is ${label(data.meshStatus).toLowerCase()}. Verify the bridge before opening sessions.` : "Configure the MeshCentral connection on the portal host; credentials stay on the server."],
    [data.orgsNeedingGroup === 0, "Customer groups", data.orgsNeedingGroup ? `${data.orgsNeedingGroup} active organization(s) still need a MeshCentral device-group ID.` : "Every active organization has a device group, or there are no active organizations yet."],
    [data.needAgent === 0, "Device agents", data.needAgent ? `${data.needAgent} device(s) need an agent link. Install the official group-specific agent in MeshCentral, or link an existing node, then sync.` : "Every listed device is linked to a MeshCentral node."],
    [data.needConsent === 0, "Customer permission", data.needConsent ? `${data.needConsent} linked device(s) are waiting for the customer administrator to grant consent.` : "No linked device is waiting for customer consent."],
    [data.total > 0 && data.ready === data.total, "Live connection readiness", `${data.ready} of ${data.total} device(s) are ready now; ${offline} linked device(s) are offline or need a fresh agent sync.`],
  ];
  const statusTone = data.meshStatus === "ok" ? "ok" : data.meshStatus === "error" ? "bad" : "warn";
  return card("Remote access setup", [
    h("div", { class: `banner ${statusTone}` },
      h("div", { class: "grow" }, h("strong", {}, `MeshCentral · ${label(data.meshStatus)}`), h("p", { class: "small" }, data.meshDetail || "No connection details are available.")),
      data.meshCheckedAt ? h("small", { class: "muted" }, `Checked ${fmtRelative(data.meshCheckedAt)}`) : null),
    h("p", { class: "muted small" }, "Remote sessions open in MeshCentral and are recorded in OSVIA. Device agents are installed or updated from MeshCentral with the customer's authorization and the required local administrator access; this portal does not silently install software on customer devices."),
    h("ol", { class: "desk-checklist" }, steps.map(([done, title, detail]) => h("li", { class: done ? "done" : "" },
      h("span", { class: "tick", "aria-hidden": "true" }, done ? "✓" : "!"),
      h("div", {}, h("strong", {}, title), h("small", { class: "muted block" }, detail))))),
    h("div", { class: "row-actions wrap" },
      isRole("admin") ? button("Check MeshCentral", async () => {
        const result = await api("POST", "/api/integrations/meshcentral/check");
        toast(`MeshCentral: ${label(result.status)}${result.detail ? ` · ${result.detail}` : ""}`, result.status === "ok" ? "ok" : "error");
        onRefresh?.();
      }, { kind: "small", iconName: "pulse" }) : null,
      data.meshUrl ? h("a", { class: "btn small ghost", href: data.meshUrl, target: "_blank", rel: "noopener" }, "Open MeshCentral") : null,
      isRole("admin") ? h("a", { class: "btn small ghost", href: "#/settings?tab=system" }, "System health") : h("span", { class: "muted small" }, "Ask an OSVIA administrator to check system health."),
      h("a", { class: "btn small ghost", href: "#/organizations" }, "Map customer groups")),
  ]);
}

export async function remoteDeskPage(main, query = currentQuery()) {
  clear(main, skeleton(6));
  let data;
  try {
    data = await api("GET", "/api/devices/remote");
  } catch (error) {
    clear(main, pageHeader("Remote Desk"), errorBox(error, () => remoteDeskPage(main, query)));
    return;
  }
  const filter = query.get("view") || "all";
  const searchValue = String(query.get("q") || "").trim();
  const organizationValue = query.get("organizationId") || "";
  const organizations = [...new Map(data.items.map((item) => [String(item.organizationId), item.organizationName])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1]));
  const offlineCount = data.items.filter((item) => item.managed && (item.reachability !== "online" || !item.agentFresh)).length;
  const attentionCount = data.items.filter((item) => !item.ready).length;
  const views = [
    ["all", "All", data.total],
    ["ready", "Ready", data.ready],
    ["attention", "Needs attention", attentionCount],
    ["agent", "Need agent", data.needAgent],
    ["consent", "Need consent", data.needConsent],
    ["offline", "Offline / stale", offlineCount],
    ["diagnose", "Can diagnose", data.canDiagnose],
  ];
  const shown = data.items.filter((item) => {
    if (filter === "ready") return item.ready;
    if (filter === "attention") return !item.ready;
    if (filter === "agent") return !item.managed;
    if (filter === "consent") return item.managed && !item.consent;
    if (filter === "offline") return item.managed && (item.reachability !== "online" || !item.agentFresh);
    if (filter === "diagnose") return item.canDiagnose;
    return true;
  }).filter((item) => {
    if (organizationValue && String(item.organizationId) !== organizationValue) return false;
    if (!searchValue) return true;
    return `${item.name} ${item.organizationName} ${item.operatingSystem} ${item.address}`.toLowerCase().includes(searchValue.toLowerCase());
  });
  const diagHost = h("div");
  const reload = () => remoteDeskPage(main, currentQuery());
  const syncNow = async () => {
    const result = await api("POST", "/api/integrations/meshcentral/sync");
    if (result.status === "not_configured") toast("MeshCentral is not configured on this server yet.", "error");
    else if (result.status === "error") toast(`Sync finished with errors: ${(result.errors || []).slice(0, 1).join(" ")}`, "error");
    else toast(`MeshCentral sync: ${result.created || 0} new, ${result.updated || 0} updated.`);
    reload();
  };
  const rowActions = (item) => h("div", { class: "row-actions wrap" },
    button("Diagnose", async () => {
      const result = await api("POST", `/api/devices/${item.id}/diagnose`);
      clear(diagHost, card(item.name, diagnoseView(result)));
      toast(result.ping.ok ? `${item.name}: the OSVIA server can reach it.` : `${item.name}: the OSVIA server cannot reach it.`);
    }, { kind: "small", iconName: "pulse", disabled: !item.canDiagnose }),
    item.canCheck ? button("Check now", async () => {
      const r = await api("POST", `/api/devices/${item.id}/check`);
      toast(`${item.name} is ${label(r.device.reachability).toLowerCase()}.`);
      reload();
    }, { kind: "small ghost", iconName: "refresh" }) : null,
    button("Desktop", () => launchRemote(item, "desktop", "Remote Desk — desktop"), { kind: "small primary", iconName: "remote", disabled: !item.ready, title: item.ready ? null : item.nextStep }),
    button("Terminal", () => launchRemote(item, "terminal", "Remote Desk — terminal"), { kind: "small", disabled: !item.ready }),
    button("Files", () => launchRemote(item, "files", "Remote Desk — files"), { kind: "small", disabled: !item.ready }),
    !item.managed ? button("Link agent", () => linkAgentDialog(item, reload), { kind: "ghost small" }) : null,
    h("a", { class: "btn small ghost", href: `#/devices/${item.id}` }, "Troubleshoot"));
  const table = h("div", { class: "table-card" }, h("table", { class: "table" },
    h("thead", {}, h("tr", {}, ["Device", "Organization", "Status", "Next step", ""].map((t) => h("th", {}, t)))),
    h("tbody", {}, shown.length ? shown.map((item) => h("tr", {},
      h("td", { "data-label": "Device" }, h("a", { href: `#/devices/${item.id}` }, h("strong", {}, item.name)), h("small", { class: "muted block" }, [item.operatingSystem || "OS unknown", item.address].filter(Boolean).join(" · ")), item.lastChecked ? h("small", { class: "muted block" }, `Agent checked ${fmtRelative(item.lastChecked)}`) : null),
      h("td", { "data-label": "Organization" }, item.organizationName),
      h("td", { "data-label": "Status" }, badge(item.reachability), item.consent ? badge("ok", "Consent") : badge("muted", "No consent"), item.managed ? badge(item.agentFresh ? "info" : "warn", item.agentFresh ? "Agent linked" : "Status stale") : badge("muted", "No agent")),
      h("td", { "data-label": "Next step" }, item.ready ? badge("ok", "Ready") : badge("warn", item.blocked || "Not ready"), h("small", { class: "muted block" }, item.nextStep)),
      h("td", { "data-label": "" }, rowActions(item)))) : h("tr", {}, h("td", { colspan: "5" }, empty("No devices in this view", "Add a device under Devices, or choose All."))))));
  const stats = h("div", { class: "desk-stats" },
    [["Devices", data.total], ["Ready now", data.ready], ["Needs attention", attentionCount], ["Need agent", data.needAgent], ["Need consent", data.needConsent], ["Offline / stale", offlineCount]].map(([title, value]) => h("div", { class: "stat" }, h("span", { class: "stat-label" }, title), h("span", { class: "stat-value" }, value))));
  const search = h("input", { type: "search", value: searchValue, placeholder: "Device, organization, OS or address", "aria-label": "Search remote devices" });
  const organization = h("select", { "aria-label": "Filter by organization" }, h("option", { value: "" }, "All organizations"), organizations.map(([id, name]) => h("option", { value: id }, name)));
  organization.value = organizationValue;
  const applyFilters = () => {
    const params = new URLSearchParams();
    if (filter !== "all") params.set("view", filter);
    if (search.value.trim()) params.set("q", search.value.trim());
    if (organization.value) params.set("organizationId", organization.value);
    const queryString = params.toString();
    location.hash = `#/remote${queryString ? `?${queryString}` : ""}`;
  };
  search.addEventListener("keydown", (event) => { if (event.key === "Enter") applyFilters(); });
  const filterBar = h("div", { class: "filters desk-filters" },
    h("label", {}, "Search fleet", search),
    h("label", {}, "Customer", organization),
    button("Apply filters", applyFilters, { kind: "ghost" }));
  const tabLinks = h("nav", { class: "tabs" }, views.map(([key, title, count]) => {
    const params = new URLSearchParams();
    if (key !== "all") params.set("view", key);
    if (searchValue) params.set("q", searchValue);
    if (organizationValue) params.set("organizationId", organizationValue);
    const queryString = params.toString();
    return h("a", { href: `#/remote${queryString ? `?${queryString}` : ""}`, class: filter === key ? "active" : "" }, `${title} (${count})`);
  }));
  clear(main,
    pageHeader("Remote Desk", data.ready ? `${data.ready} device(s) are verified online and ready for a remote session.` : "Track server health, customer consent, agent installation and live device readiness from one place.", [
      data.meshUrl ? h("a", { class: "btn ghost", href: data.meshUrl, target: "_blank", rel: "noopener" }, "Open MeshCentral") : null,
      button("Sync MeshCentral", syncNow, { kind: "ghost", iconName: "refresh" }),
      button("Refresh", reload, { kind: "ghost", iconName: "refresh" }),
    ]),
    deskBanner(data, reload),
    stats,
    filterBar,
    tabLinks,
    diagHost,
    table);
}

async function remoteDialog(d) {
  const tickets = await api("GET", `/api/tickets?deviceId=${d.id}&status=active&limit=20`).catch(() => ({ items: [] }));
  formDialog(`Remote session on ${d.name}`, [
    { type: "note", label: "MeshCentral opens in a new tab and asks you to sign in with your own MeshCentral account. The customer is notified and the session is recorded with your reason." },
    { name: "mode", label: "Session type", type: "select", options: [["desktop", "Remote Desktop"], ["terminal", "Terminal"], ["files", "Files"], ["general", "Device page"]] },
    { name: "ticketId", label: "Related ticket", type: "select", options: [["", "None"], ...tickets.items.map((t) => [String(t.id), `${t.number} ${t.title}`])] },
    { name: "reason", label: "Reason", required: true, max: 300, full: true, placeholder: "e.g. Installing the accounts printer driver" },
  ], async (values, close) => {
    const win = window.open("about:blank", "_blank");
    try {
      const res = await api("POST", `/api/devices/${d.id}/remote`, { mode: values.mode, reason: values.reason, ticketId: values.ticketId ? Number(values.ticketId) : undefined });
      close();
      if (win && !win.closed) {
        win.location.replace(res.url);
        toast("Session recorded. If MeshCentral asks you to sign in, tick Remember this device.");
      } else {
        openMeshSession(res.url, values.mode);
      }
    } catch (error) {
      if (win && !win.closed) win.close();
      throw error;
    }
  }, { submitLabel: "Start session" });
}

function maintenanceToday(timeZone = state.org?.timezone || "Africa/Kampala") {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date()).filter((part) => part.type !== "literal").map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function verificationBadge(status) {
  if (status === "verified") return badge("ok", "Verified");
  if (status === "issue_found") return badge("breached", "Issue found");
  if (status === "not_applicable") return badge("muted", "Not applicable");
  return badge("pending", "Not checked");
}

function checklistResults(items = []) {
  if (!items.length) return null;
  const tones = { passed: ["ok", "Passed"], issue_found: ["breached", "Issue found"], not_applicable: ["muted", "N/A"], not_checked: ["pending", "Not checked"] };
  return h("ul", { class: "checklist small" }, items.map((item) => {
    const [tone, text] = tones[item.result] || tones.not_checked;
    return h("li", {}, badge(tone, text), h("span", {}, item.label), item.note ? h("small", { class: "muted block" }, item.note) : null);
  }));
}

export async function maintenancePage(main, query) {
  const staff = isStaff();
  const tab = query.get("tab") || "schedules";
  const tabs = h("nav", { class: "tabs" },
    h("a", { href: "#/maintenance", class: tab === "schedules" ? "active" : "" }, "Planned"),
    h("a", { href: "#/maintenance?tab=records", class: tab === "records" ? "active" : "" }, "Completed work"));
  const actions = [button("Download report", () => reportDialog(), { kind: "ghost", iconName: "download" })];
  if (staff) {
    actions.push(button("Record work", () => recordDialog(() => table.refresh()), { kind: "ghost", iconName: "plus" }));
    actions.push(button("Plan maintenance", () => scheduleDialog(null, () => table.refresh()), { kind: "primary", iconName: "calendar" }));
  }
  let table;
  const summaryHost = h("div", { class: "stats", "aria-label": "Maintenance summary" }, skeleton(3));
  if (tab === "records") {
    table = dataTable({
      columns: [
        { label: "Date", render: (m) => fmtDate(m.performedAt) },
        staff ? { label: "Organization", key: "organizationName" } : null,
        { label: "Asset / location", render: (m) => h("div", {}, h("strong", {}, m.facilityAssetName || m.deviceName || "General"), m.locationLabel ? h("small", { class: "muted block" }, m.locationLabel) : null) },
        { label: "Work performed", render: (m) => h("div", {}, h("span", { class: "pre" }, m.summary), checklistResults(m.checklistItems)) },
        { label: "Post-work check", render: (m) => h("div", {}, verificationBadge(m.verificationStatus), m.verificationNote ? h("small", { class: "muted block" }, m.verificationNote) : null) },
        { label: "Technician", key: "technician" },
        staff ? { label: "Time", render: (m) => (m.minutesSpent ? `${m.minutesSpent} min` : "—") } : null,
      ].filter(Boolean),
      searchPlaceholder: null,
      load: (q) => api("GET", `/api/maintenance/records?${q}`),
      emptyText: "No maintenance has been recorded yet.",
    });
  } else {
    table = dataTable({
      columns: [
        { label: "Task", sort: "title", render: (s) => h("div", {}, h("strong", {}, s.title), s.notes ? h("small", { class: "muted block" }, s.notes) : null, s.checklistItems?.length ? h("small", { class: "muted block" }, `${s.checklistItems.length} checklist item(s)`) : null, h("small", { class: "muted block" }, s.lastCompletedAt ? `Last completed ${fmtDateTime(s.lastCompletedAt)}` : "No completion logged yet")) },
        staff ? { label: "Organization", key: "organizationName" } : null,
        { label: "Device", render: (s) => s.deviceName || "—" },
        { label: "Due", sort: "due", render: (s) => s.overdue
          ? h("div", {}, badge("breached", `${s.daysOverdue} day${s.daysOverdue === 1 ? "" : "s"} overdue`), h("small", { class: "muted block" }, fmtDate(s.nextDue)))
          : s.dueSoon
            ? h("div", {}, badge("pending", s.daysUntilDue === 0 ? "Due today" : `Due in ${s.daysUntilDue} day${s.daysUntilDue === 1 ? "" : "s"}`), h("small", { class: "muted block" }, fmtDate(s.nextDue)))
            : fmtDate(s.nextDue) },
        { label: "Repeats", render: (s) => (s.intervalDays ? `Every ${s.intervalDays} days` : "Once") },
        { label: "Technician", render: (s) => s.assigneeName || "—" },
        staff ? { label: "", render: (s) => h("div", { class: "row-actions" },
          button("Complete", () => completeDialog(s, () => table.refresh()), { kind: "small primary" }),
          button("Edit", () => scheduleDialog(s, () => table.refresh()), { kind: "small ghost" })) } : null,
      ].filter(Boolean),
      filters: staff ? [{ name: "due", label: "Due", value: query.get("due") || (query.get("overdue") === "1" ? "overdue" : ""), options: [["", "All planned"], ["overdue", "Overdue only"], ["soon", "Due in next 7 days"]] }, { name: "assigned", label: "Technician", value: "", options: [["", "Anyone"], ["me", "Assigned to me"]] }] : [],
      defaultSort: { key: "due", dir: "asc" },
      searchPlaceholder: null,
      load: (q) => api("GET", `/api/maintenance/schedules?${q}`),
      emptyText: "No maintenance is planned.",
    });
  }
  clear(main,
    pageHeader("Preventive maintenance", "Plan care, see what needs attention, and record the post-work check separately. Due status is a schedule date, not live device-health telemetry.", actions),
    tabs,
    tab === "records" ? null : summaryHost,
    table.el);
  if (tab !== "records") {
    try {
      const summary = await api("GET", "/api/maintenance/summary");
      if (summaryHost.isConnected) clear(summaryHost,
        stat("Active plans", summary.activeSchedules, { hint: "One-off and recurring tasks", href: "#/maintenance" }),
        stat("Overdue", summary.overdue, { tone: summary.overdue ? "bad" : "", hint: "Past their due date", href: "#/maintenance?due=overdue" }),
        stat("Due in 7 days", summary.dueSoon, { tone: summary.dueSoon ? "warn" : "", hint: `Schedule dates · as of ${fmtDate(summary.asOf)}`, href: "#/maintenance?due=soon" }),
        stat("Work logged · 30 days", summary.completedLast30Days, { hint: "Recorded maintenance entries", href: "#/maintenance?tab=records" }));
    } catch (error) {
      if (summaryHost.isConnected) clear(summaryHost, errorBox(error, () => maintenancePage(main, query)));
    }
  }
}

async function deviceOptions(organizationId) {
  if (!organizationId) return [];
  const data = await api("GET", `/api/devices?limit=100&sort=name&dir=asc${isStaff() ? `&organizationId=${organizationId}` : ""}`);
  return data.items.map((d) => [String(d.id), d.name]);
}

async function maintenanceTimeZone(organizationId) {
  if (!isStaff() && state.org?.timezone) return state.org.timezone;
  try {
    const data = await api("GET", `/api/organizations/${organizationId}`);
    return data.organization?.timezone || "Africa/Kampala";
  } catch {
    return state.org?.timezone || "Africa/Kampala";
  }
}

async function pickOrg(title, next) {
  formDialog(title, [{ name: "organizationId", label: "Organization", type: "select", required: true, options: await orgOptions() }], async (values, close) => {
    close();
    await next(Number(values.organizationId));
  }, { submitLabel: "Continue" });
}

async function scheduleDialog(schedule, onDone) {
  const open = async (organizationId) => {
    const [devices, staffList] = await Promise.all([deviceOptions(organizationId), staffOptions()]);
    formDialog(schedule ? "Edit planned maintenance" : "Plan maintenance", [
      { name: "title", label: "Task", required: true, max: 160, value: schedule?.title, placeholder: "e.g. Quarterly antivirus and updates review" },
      { name: "nextDue", label: "Due date", type: "date", required: true, value: schedule?.nextDue },
      { name: "intervalDays", label: "Repeat every (days)", type: "number", min: 1, maxValue: 3650, value: schedule?.intervalDays ?? "", help: "Leave empty for a one-off task." },
      { name: "deviceId", label: "Device", type: "select", options: [["", "Whole organization"], ...devices], value: schedule?.deviceId ? String(schedule.deviceId) : "" },
      { name: "assignedTo", label: "Technician", type: "select", options: [["", "Unassigned"], ...staffList], value: schedule?.assignedTo ? String(schedule.assignedTo) : "" },
      { name: "checklist", label: "Checklist template", type: "textarea", rows: 4, max: 4000, value: schedule?.checklistItems?.join("\n") || "", full: true, help: "One check per line (up to 20). Each completion saves its own outcomes, so later template edits do not rewrite history." },
      { name: "notes", label: "Notes", type: "textarea", rows: 2, max: 2000, value: schedule?.notes, full: true },
      schedule ? { name: "active", label: "Active", type: "checkbox", value: schedule.active } : null,
    ].filter(Boolean), async (values, close) => {
      const body = { ...values, intervalDays: values.intervalDays || null, deviceId: values.deviceId ? Number(values.deviceId) : null, assignedTo: values.assignedTo ? Number(values.assignedTo) : null, checklistItems: values.checklist.split(/\r?\n/).map((item) => item.trim()).filter(Boolean) };
      delete body.checklist;
      if (schedule) await api("PATCH", `/api/maintenance/schedules/${schedule.id}`, body);
      else await api("POST", "/api/maintenance/schedules", { ...body, organizationId });
      close();
      toast("Saved.");
      onDone?.();
    }, { wide: true });
  };
  if (schedule) open(schedule.organizationId);
  else pickOrg("Plan maintenance for", open);
}

function completeDialog(schedule, onDone) {
  const checklistFields = (schedule.checklistItems || []).flatMap((item, index) => [
    { name: `check_result_${index}`, label: item, type: "select", options: [["not_checked", "Not checked"], ["passed", "Passed"], ["issue_found", "Issue found"], ["not_applicable", "Not applicable"]], value: "not_checked" },
    { name: `check_note_${index}`, label: `Evidence / note · ${item}`, type: "textarea", rows: 2, max: 500, help: "Required if this item is marked Issue found." },
  ]);
  formDialog(`Complete: ${schedule.title}`, [
    ...(schedule.checklistItems?.length ? [{ type: "note", label: "Record an outcome for each planned check. Issue-found items require an observation; all outcomes are saved with this work record." }] : []),
    { name: "summary", label: "Work performed", type: "textarea", required: true, max: 4000, full: true, help: "The customer's administrators see this." },
    ...checklistFields,
    { name: "verificationStatus", label: "Post-work check", type: "select", options: [["not_checked", "Not checked"], ["verified", "Passed"], ["issue_found", "Issue found"], ["not_applicable", "Not applicable"]], value: "not_checked", help: "Mark Passed only when the relevant check was actually performed." },
    { name: "verificationNote", label: "Check evidence or issue", type: "textarea", rows: 2, max: 2000, full: true, help: "Required for Issue found. Record the observed result or remaining risk; never include passwords." },
    { name: "performedAt", label: "Date performed", type: "date", value: maintenanceToday(schedule.organizationTimezone) },
    { name: "minutesSpent", label: "Time spent (minutes)", type: "number", min: 1, maxValue: 1440 },
  ], async (values, close) => {
    const checklistItems = (schedule.checklistItems || []).map((label, index) => ({ label, result: values[`check_result_${index}`], note: values[`check_note_${index}`] || "" }));
    const body = { ...values, checklistItems, minutesSpent: values.minutesSpent || undefined };
    for (let index = 0; index < checklistItems.length; index += 1) {
      delete body[`check_result_${index}`];
      delete body[`check_note_${index}`];
    }
    await api("POST", `/api/maintenance/schedules/${schedule.id}/complete`, body);
    close();
    const checkMessage = values.verificationStatus === "issue_found"
      ? "A post-work issue was recorded; review it and plan any follow-up."
      : values.verificationStatus === "not_checked"
        ? "No post-work check was recorded."
        : values.verificationStatus === "verified"
          ? "The post-work check passed."
          : "The post-work check was marked not applicable.";
    toast(`${schedule.intervalDays ? "Work recorded; the next date was scheduled." : "Work recorded."} ${checkMessage}`);
    onDone?.();
  }, { submitLabel: "Mark complete" });
}

function recordDialog(onDone) {
  pickOrg("Record work for", async (organizationId) => {
    const devices = await deviceOptions(organizationId);
    const timeZone = await maintenanceTimeZone(organizationId);
    formDialog("Record maintenance work", [
      { name: "deviceId", label: "Device", type: "select", options: [["", "General"], ...devices] },
      { name: "summary", label: "Work performed", type: "textarea", required: true, max: 4000, full: true },
      { name: "verificationStatus", label: "Post-work check", type: "select", options: [["not_checked", "Not checked"], ["verified", "Passed"], ["issue_found", "Issue found"], ["not_applicable", "Not applicable"]], value: "not_checked", help: "Mark Passed only when the relevant check was actually performed." },
      { name: "verificationNote", label: "Check evidence or issue", type: "textarea", rows: 2, max: 2000, full: true, help: "Required for Issue found. Record the observed result or remaining risk; never include passwords." },
      { name: "performedAt", label: "Date performed", type: "date", required: true, value: maintenanceToday(timeZone) },
      { name: "minutesSpent", label: "Time spent (minutes)", type: "number", min: 1, maxValue: 1440 },
    ], async (values, close) => {
      await api("POST", "/api/maintenance/records", { ...values, organizationId, deviceId: values.deviceId ? Number(values.deviceId) : null, minutesSpent: values.minutesSpent || undefined });
      close();
      toast("Work recorded.");
      onDone?.();
    }, { wide: true });
  });
}

async function reportDialog() {
  const today = maintenanceToday();
  const fields = [];
  if (isStaff()) fields.push({ name: "organizationId", label: "Organization", type: "select", required: true, options: await orgOptions() });
  fields.push({ name: "from", label: "From", type: "date", required: true, value: `${today.slice(0, 7)}-01` }, { name: "to", label: "To", type: "date", required: true, value: today });
  formDialog("Maintenance report (PDF)", fields, async (values, close) => {
    await download(`/api/maintenance/report.pdf?${new URLSearchParams(Object.entries(values).filter(([, v]) => v))}`);
    close();
  }, { submitLabel: "Download" });
}
