import { api, badge, button, card, clear, empty, errorBox, fmtDateTime, fmtRelative, h, pageHeader, skeleton, stat, toast } from "./core.js";

function issueLabel(issue) {
  if (issue.state === "offline") return "Offline · fresh check";
  if (issue.state === "down") return "Down · failure threshold reached";
  if (issue.state === "stale") return issue.lastReported === "offline" ? "Stale · last reported offline" : "Stale · no recent check";
  if (issue.state === "unknown" && issue.lastChecked) return "Unknown · latest check had no usable reachability result";
  return issue.lastChecked ? "Unknown status" : "Never checked";
}

function issueCard(issue, kind, reload) {
  const href = kind === "device" ? `#/devices/${issue.id}` : `#/monitoring/${issue.id}`;
  const facts = kind === "device"
    ? [issue.organizationName, issue.source === "meshcentral" ? "MeshCentral agent" : "OSVIA network probe", issue.operatingSystem].filter(Boolean)
    : [issue.organizationName, issue.type.toUpperCase(), issue.errorCode].filter(Boolean);
  const actions = [h("a", { class: "btn small ghost", href }, "Open record")];
  if (issue.canCheck && kind === "device") actions.push(button("Check now", async () => {
    const result = await api("POST", `/api/devices/${issue.id}/check`);
    toast(`Latest status: ${result.device.reachability}.`);
    await reload();
  }, { kind: "small ghost", iconName: "refresh" }));
  if (issue.canCheck && kind === "monitor") actions.push(button("Check now", async () => {
    const result = await api("POST", `/api/monitors/${issue.id}/run`);
    toast(`Latest monitor status: ${result.monitor.status}.`);
    await reload();
  }, { kind: "small ghost", iconName: "refresh" }));
  const observed = issue.lastChecked ? `Last observation ${fmtRelative(issue.lastChecked)} (${fmtDateTime(issue.lastChecked)})` : "No recorded check";
  return h("article", { class: `ai-issue ${issue.state}` },
    h("div", { class: "ai-issue-main" },
      h("div", { class: "ai-issue-title" }, h("strong", {}, `${issue.token} · ${issue.name}`), badge(issue.state)),
      h("small", { class: "muted block" }, facts.join(" · ")),
      h("small", { class: "muted block" }, `${issueLabel(issue)} · ${observed}`)),
    h("div", { class: "ai-issue-actions" }, actions));
}

function attentionList(items, kind, reload, omitted) {
  if (!items.length) return empty("No attention items", "There are no currently reported items in this category.");
  return h("div", {}, items.map((item) => issueCard(item, kind, reload)), omitted ? h("p", { class: "muted small" }, `${omitted} more record(s) are not shown here. The totals above still include them.`) : null);
}

export async function aiOperationsPage(main) {
  clear(main, pageHeader("AI Operations", "OpenAI-assisted triage grounded in OSVIA's current status records. Recommendations are advisory; endpoint changes are not run by AI."), skeleton(5));
  let data;
  try {
    data = await api("GET", "/api/ai/overview");
  } catch (error) {
    clear(main, pageHeader("AI Operations", "Fleet status, verified checks, and safe next steps."), errorBox(error, () => aiOperationsPage(main)));
    return;
  }
  const refresh = () => aiOperationsPage(main);
  const aiAnswer = h("div", { class: "ai-answer", "aria-live": "polite" }, empty("Ready for triage", "Ask a question or use the suggested request to analyze the current snapshot."));
  const prompt = h("textarea", { rows: 3, maxlength: 2000, placeholder: "Example: Prioritize the offline and stale machines. Explain what is confirmed and what I should verify next." });
  const analyze = button("Analyze current status", async () => {
    clear(aiAnswer, h("div", { class: "ai-loading" }, skeleton(3)));
    const result = await api("POST", "/api/ai/triage", { question: prompt.value.trim() });
    clear(aiAnswer, h("div", { class: "ai-answer-meta muted small" }, `Evidence as of ${fmtDateTime(result.asOf)} · ${result.model} · ${result.devices.offline} fresh offline · ${result.devices.stale} stale · ${result.monitors.down} monitors down`), h("div", { class: "pre" }, result.analysis));
  }, { kind: "primary", iconName: "activity", disabled: !data.configured });
  const integrationNotice = data.configured
    ? h("div", { class: "banner info" }, `OpenAI is configured (${data.model}). Analyze sends a minimized snapshot: status, source, timestamps, check type and sanitized error categories. Device/customer names, organization names, network addresses, serial numbers, and notes are excluded. Do not put credentials or personal data in your question. The analysis is not stored as chat history.`)
    : h("div", { class: "banner warn" }, "OpenAI is not configured. An administrator can add the key in Dashboard → Settings → AI provider. Never put the key in source code or chat.");
  const triageCard = card("Ask the operations assistant", [
    integrationNotice,
    h("div", { class: "field ai-prompt" }, h("label", {}, "What should the assistant review?"), prompt, h("small", { class: "muted" }, "The portal passes the current snapshot and your question to OpenAI for this request.")),
    h("div", { class: "row" }, analyze, button("Clear answer", () => clear(aiAnswer, empty("Ready for triage", "Run an analysis to see current, evidence-based guidance.")), { kind: "ghost" })),
    aiAnswer,
  ]);
  const deviceStats = data.devices;
  const monitorStats = data.monitors;
  const runnerTone = data.monitorRunner.status === "ok" ? "ok" : data.monitorRunner.status === "stale" || data.monitorRunner.status === "unknown" ? "warn" : "bad";
  const meshTone = data.meshcentral.status === "ok" ? "ok" : data.meshcentral.status === "not_configured" ? "" : "warn";
  const stats = h("div", { class: "stats" },
    stat("Devices · fresh online", deviceStats.online, { tone: "ok", hint: "Fresh reachability evidence" }),
    stat("Devices · fresh offline", deviceStats.offline, { tone: deviceStats.offline ? "bad" : "ok", hint: "Recent check reported offline" }),
    stat("Devices · stale", deviceStats.stale, { tone: deviceStats.stale ? "warn" : "ok", hint: "Last check is outside its freshness window" }),
    stat("Devices · unknown", deviceStats.unknown, { tone: deviceStats.unknown ? "warn" : "ok", hint: "Never checked or no usable status" }),
    stat("Monitors · down", monitorStats.down, { tone: monitorStats.down ? "bad" : "ok", hint: `${monitorStats.total} configured monitors` }),
    stat("Monitors · stale / unknown", monitorStats.stale + monitorStats.unknown, { tone: monitorStats.stale + monitorStats.unknown ? "warn" : "ok", hint: "Check freshness matters" }),
    stat("Open incidents", data.incidents.open, { tone: data.incidents.open ? "bad" : "ok", hint: `Critical ${data.incidents.bySeverity.critical || 0} · major ${data.incidents.bySeverity.major || 0}` }),
    stat("Monitor check runner", badge(data.monitorRunner.status), { tone: runnerTone, hint: data.monitorRunner.checkedAt ? `Updated ${fmtRelative(data.monitorRunner.checkedAt)}` : data.monitorRunner.detail }),
  );
  const mesh = card("Connected monitoring sources", h("div", { class: "ai-source-row" },
    h("div", {}, h("strong", {}, "OSVIA monitor runner"), h("small", { class: "muted block" }, data.monitorRunner.detail), h("small", { class: "muted" }, data.monitorRunner.checkedAt ? `Last update ${fmtDateTime(data.monitorRunner.checkedAt)}` : "No successful update recorded")),
    badge(data.monitorRunner.status, data.monitorRunner.status),
    h("div", {}, h("strong", {}, "MeshCentral device agent sync"), h("small", { class: "muted block" }, data.meshcentral.detail), h("small", { class: "muted" }, data.meshcentral.checkedAt ? `Last check ${fmtDateTime(data.meshcentral.checkedAt)}` : "No health check recorded")),
    badge(data.meshcentral.status, data.meshcentral.status)), { cls: meshTone === "bad" ? "" : "" });
  const actions = [button("Refresh status", refresh, { kind: "ghost", iconName: "refresh" })];
  if (data.meshcentral.configured) actions.unshift(button("Sync MeshCentral", async () => {
    const result = await api("POST", "/api/integrations/meshcentral/sync");
    toast(result.status === "ok" ? `MeshCentral sync complete: ${result.updated || 0} updated.` : "MeshCentral sync reported an issue.", result.status === "ok" ? "ok" : "error");
    await refresh();
  }, { kind: "ghost", iconName: "refresh" }));

  clear(main,
    pageHeader("AI Operations", "OpenAI-assisted triage grounded in OSVIA's current status records. Recommendations are advisory; endpoint changes are not run by AI.", actions),
    data.asOf ? h("p", { class: "muted small ai-asof" }, `Portal evidence snapshot: ${fmtDateTime(data.asOf)}. “Offline” means a fresh OSVIA check or MeshCentral agent sync reported offline; stale and unknown are shown separately.`) : null,
    stats,
    mesh,
    triageCard,
    h("div", { class: "ai-columns" },
      card("Devices requiring review", [h("p", { class: "muted small" }, "References such as D01 are local labels for the AI response and are not sent with device identity."), attentionList(deviceStats.issues, "device", refresh, deviceStats.omittedIssues)]),
      card("Monitors requiring review", [h("p", { class: "muted small" }, "Only monitor type, state, observation age, response and sanitized error category are used for AI analysis."), attentionList(monitorStats.issues, "monitor", refresh, monitorStats.omittedIssues)])));
}
