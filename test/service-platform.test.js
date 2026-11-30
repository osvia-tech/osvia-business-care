import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { bootstrap, startServer } from "./helpers.js";

let env;
let ctx;
const now = () => new Date().toISOString();

before(async () => {
  env = await startServer();
  ctx = await bootstrap(env.base);
});

after(async () => {
  await env.close();
});

function ticketFor(incidentId) {
  return env.db.prepare("SELECT * FROM tickets WHERE incident_id = ? ORDER BY id LIMIT 1").get(incidentId);
}

describe("paying-customer service platform", () => {
  test("an alert opens exactly one prioritized ticket and recovery resolves it", async () => {
    const techId = (await ctx.tech.get("/api/me")).data.user.id;
    const assigned = await ctx.admin.post(`/api/organizations/${ctx.orgA}/technicians`, { userId: techId, assignmentRole: "primary" });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.data.technicians.find((row) => row.userId === techId).assignmentRole, "primary");

    const created = await ctx.admin.post("/api/incidents", {
      organizationId: ctx.orgA,
      title: "Reception PC stopped responding",
      severity: "major",
      customerVisible: true,
      summary: "Two consecutive checks failed.",
    });
    assert.equal(created.status, 201);
    const incident = created.data.incident;
    assert.equal(incident.kind, "availability");
    assert.ok(incident.ticketId, "the alert opened a ticket automatically");
    assert.equal(incident.ticketStatus, "new");

    const ticket = ticketFor(incident.id);
    assert.equal(ticket.source, "incident");
    assert.equal(ticket.source_key, `incident:${incident.id}`);
    assert.equal(ticket.priority, "high");
    assert.equal(ticket.assigned_to, techId, "the primary technician is assigned");
    assert.equal(ticket.organization_id, ctx.orgA);

    const duplicate = await ctx.admin.post(`/api/incidents/${incident.id}/ticket`, {});
    assert.equal(duplicate.status, 409);

    const hidden = await ctx.custB.get(`/api/incidents/${incident.id}`);
    assert.equal(hidden.status, 404, "another customer cannot read the alert");

    const detail = await ctx.custA.get(`/api/incidents/${incident.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.incident.ticketId, ticket.id);

    const resolved = await ctx.admin.patch(`/api/incidents/${incident.id}`, { status: "resolved", summary: "The device answered again." });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.data.incident.ticketStatus, "resolved");
    assert.equal(ticketFor(incident.id).status, "resolved");
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE incident_id = ?").get(incident.id).n, 1);
  });

  test("only real telemetry raises health alerts, and recovery clears them", async () => {
    const device = (await ctx.custA.post("/api/devices", { name: "Finance workstation", assetType: "computer" })).data.device;
    const critical = await ctx.admin.post(`/api/devices/${device.id}/telemetry`, {
      source: "manual",
      observedAt: now(),
      cpuPercent: 12,
      diskPercent: 96,
      diskFreeGb: 2,
      services: [{ name: "Print Spooler", status: "stopped" }],
    });
    assert.equal(critical.status, 200);
    assert.equal(critical.data.device.telemetry.cpuPercent, 12);
    assert.equal(critical.data.device.telemetry.reported, true);

    const disk = env.db.prepare("SELECT * FROM incidents WHERE device_id = ? AND kind = 'disk' AND status = 'open'").get(device.id);
    assert.ok(disk, "a real disk reading opened a disk incident");
    assert.equal(disk.severity, "major");
    assert.ok(ticketFor(disk.id), "the disk alert opened a ticket");
    const service = env.db.prepare("SELECT * FROM incidents WHERE device_id = ? AND kind = 'service:Print Spooler' AND status = 'open'").get(device.id);
    assert.ok(service, "a reported stopped service opened an incident");

    const before = env.db.prepare("SELECT COUNT(*) AS n FROM incidents WHERE device_id = ?").get(device.id).n;
    await ctx.admin.post(`/api/devices/${device.id}/telemetry`, {
      source: "manual",
      observedAt: now(),
      diskPercent: 45,
      diskFreeGb: 120,
      services: [{ name: "Print Spooler", status: "running" }],
    });
    assert.equal(env.db.prepare("SELECT status FROM incidents WHERE id = ?").get(disk.id).status, "resolved");
    assert.equal(env.db.prepare("SELECT status FROM incidents WHERE id = ?").get(service.id).status, "resolved");
    assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM incidents WHERE device_id = ?").get(device.id).n, before, "recovery did not create new incidents");

    const empty = await ctx.admin.get(`/api/devices/${device.id}`);
    assert.equal(empty.data.device.telemetry.services.length, 1);
    const unknown = (await ctx.custA.post("/api/devices", { name: "Unreported laptop" })).data.device;
    assert.equal(unknown.telemetry.reported, false);
    assert.equal(unknown.telemetry.cpuPercent, null, "missing telemetry is never shown as zero");
  });

  test("customer profile exposes plan, inventory, location and assigned team with tenant isolation", async () => {
    const device = (await ctx.custA.post("/api/devices", { name: "Boardroom PC", locationLabel: "Kampala head office" })).data.device;
    env.db.prepare("UPDATE devices SET serial_number = 'SN-ABC-123', mesh_node_id = 'node//boardroom' WHERE id = ?").run(device.id);
    env.db.prepare("UPDATE organizations SET plan_id = (SELECT id FROM service_plans WHERE name = 'Business') WHERE id = ?").run(ctx.orgA);

    const profile = await ctx.custA.get(`/api/organizations/${ctx.orgA}`);
    assert.equal(profile.status, 200);
    assert.equal(profile.data.organization.planName, "Business");
    assert.equal(profile.data.organization.planTier, "standard");
    assert.ok(profile.data.technicians.some((row) => row.assignmentRole === "primary"));
    assert.equal(profile.data.technicians[0].email, "", "customers do not see technician email addresses");
    const inventory = profile.data.devices.items.find((row) => row.id === device.id);
    assert.equal(inventory.serialNumber, "SN-ABC-123");
    assert.equal(inventory.meshLinked, true);
    assert.equal(profile.data.devices.summary.total >= 3, true);

    const denied = await ctx.custB.get(`/api/organizations/${ctx.orgA}`);
    assert.equal(denied.status, 404);
    const assignDenied = await ctx.custA.post(`/api/organizations/${ctx.orgA}/technicians`, { userId: 1, assignmentRole: "primary" });
    assert.equal(assignDenied.status, 403);
  });

  test("customer dashboard shows consent and agent state without exposing MeshCentral node ids", async () => {
    const device = (await ctx.custA.post("/api/devices", { name: "Consent dashboard PC" })).data.device;
    env.db.prepare("UPDATE devices SET mesh_node_id = 'node//private-node' WHERE id = ?").run(device.id);
    const consent = await ctx.custA.post(`/api/devices/${device.id}/consent`, { confirm: true });
    assert.equal(consent.status, 200);

    const dashboard = await ctx.custA.get("/api/dashboard");
    assert.equal(dashboard.status, 200);
    const row = dashboard.data.liveDevices.find((item) => item.id === device.id);
    assert.ok(row, "the device appears in the customer dashboard");
    assert.equal(row.agentLinked, true);
    assert.ok(row.consentAt, "recorded consent is visible");
    assert.equal(row.meshNodeId, undefined, "customers never receive the raw MeshCentral node id");

    const other = await ctx.custB.get("/api/dashboard");
    assert.equal(other.status, 200);
    assert.equal(other.data.liveDevices.some((item) => item.id === device.id), false, "tenant isolation still applies");
  });

  test("monthly customer report includes availability, unresolved issues and evidence-based recommendations", async () => {
    const open = await ctx.admin.post("/api/incidents", {
      organizationId: ctx.orgA,
      title: "Monthly report follow-up",
      severity: "minor",
      customerVisible: true,
    });
    assert.equal(open.status, 201);
    const month = new Date().toISOString().slice(0, 7);
    const report = await ctx.custA.get(`/api/reports/monthly?month=${month}`);
    assert.equal(report.status, 200);
    assert.equal(report.data.organization, "Alpha");
    assert.equal(report.data.period.from, `${month}-01`);
    assert.ok(report.data.deviceAvailability, "device availability is reported");
    assert.ok(report.data.unresolved.tickets.length >= 1);
    assert.ok(report.data.unresolved.incidents.length >= 1);
    assert.ok(report.data.recommendations.length >= 1);
    assert.ok(report.data.recommendations.some((item) => /offline|incident|ticket/i.test(item.title)));
    assert.equal(report.data.billing.currency, "UGX");

    const denied = await ctx.userA.get(`/api/reports/monthly?month=${month}`);
    assert.equal(denied.status, 403);
    const other = await ctx.custB.get(`/api/reports/monthly?month=${month}`);
    assert.equal(other.data.organization, "Bravo", "a customer cannot select another organization's report");
    const pdf = await ctx.custA.get(`/api/reports/monthly.pdf?month=${month}`);
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers.get("content-type"), /application\/pdf/);
  });

  test("service plans carry Basic, Standard and Premium tiers", async () => {
    const plans = await ctx.admin.get("/api/plans");
    assert.equal(plans.status, 200);
    const tiers = plans.data.items.map((plan) => plan.tier);
    assert.ok(tiers.includes("basic"));
    assert.ok(tiers.includes("standard"));
    assert.ok(tiers.includes("premium"));
    const first = plans.data.items.find((plan) => plan.tier === "basic");
    const updated = await ctx.admin.patch(`/api/plans/${first.id}`, { tier: "custom", reason: "Customer-specific plan" });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.plan.tier, "custom");
  });

  test("administrators can tune alert thresholds and automatic ticketing", async () => {
    const before = await ctx.admin.get("/api/settings");
    assert.equal(before.data.settings.auto_ticket_from_incidents, "1");
    const changed = await ctx.admin.patch("/api/settings", { auto_ticket_from_incidents: "0", disk_critical_percent: "85", disk_critical_free_gb: "15" });
    assert.equal(changed.status, 200);
    const after = await ctx.admin.get("/api/settings");
    assert.equal(after.data.settings.auto_ticket_from_incidents, "0");
    assert.equal(after.data.settings.disk_critical_percent, "85");
    assert.equal(after.data.settings.disk_critical_free_gb, "15");
    assert.equal((await ctx.admin.patch("/api/settings", { disk_critical_percent: "150" })).status, 400);
    await ctx.admin.patch("/api/settings", { auto_ticket_from_incidents: "1", disk_critical_percent: "90", disk_critical_free_gb: "10" });
  });
});
