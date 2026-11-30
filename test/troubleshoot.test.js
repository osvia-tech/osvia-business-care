import assert from "node:assert/strict";
import net from "node:net";
import { after, before, describe, test } from "node:test";
import { normalizeCheckHost, osFamily, packTroubleshoot, readinessReport, remoteCommands } from "../server/troubleshoot.js";
import { bootstrap, startServer } from "./helpers.js";

describe("remote troubleshooting helpers", () => {
  test("Windows, Linux and Mac get different terminal commands", () => {
    assert.equal(osFamily("Windows 11 Pro"), "windows");
    assert.equal(osFamily("Ubuntu 24.04"), "linux");
    assert.ok(remoteCommands("windows").some((item) => item.command.includes("ipconfig")));
    assert.ok(remoteCommands("linux").some((item) => item.command.includes("journalctl")));
  });

  test("readiness stops a dead name and watches a certificate that is about to expire", () => {
    const stopped = readinessReport({ dns: { ok: false, error: "no" }, ping: { ok: false }, ports: [] });
    assert.equal(stopped.state, "stop");
    const expired = readinessReport({
      dns: { ok: true, address: "1.1.1.1" }, ping: { ok: true },
      ports: [{ port: 443, name: "HTTPS", open: true }],
      tls: { ok: false, days: -2, authorized: false },
    });
    assert.equal(expired.state, "stop");
    const watch = readinessReport({
      dns: { ok: true, address: "1.1.1.1", v4: ["1.1.1.1"] }, ping: { ok: true },
      ports: [{ port: 443, name: "HTTPS", open: true }],
      tls: { ok: true, days: 3, authorized: true, issuer: "Example" },
      web: { ok: true, status: 200, ms: 40 },
    });
    assert.equal(watch.state, "watch");
    assert.match(watch.headline, /3 days/);
    const ready = readinessReport({
      dns: { ok: true, address: "1.1.1.1" }, ping: { ok: true },
      ports: [{ port: 443, name: "HTTPS", open: true }],
      tls: { ok: true, days: 40, authorized: true },
      web: { ok: true, status: 200, ms: 20 },
    });
    assert.equal(ready.state, "go");
    assert.ok(ready.steps.some((step) => step.name === "Certificate" && step.ok));
  });

  test("a website address is reduced to its host name", () => {
    assert.equal(normalizeCheckHost("https://OSVIAtech.com/status"), "osviatech.com");
    assert.equal(normalizeCheckHost("printer.local:9100"), "printer.local");
    assert.throws(() => normalizeCheckHost("169.254.1.1"), /cannot be checked/);
  });

  test("remote is blocked until MeshCentral, consent and an active organization are all present", () => {
    const blocked = packTroubleshoot({ operating_system: "Windows 11", organization_status: "active" });
    assert.equal(blocked.canRemote, false);
    assert.ok(blocked.blockers.some((text) => /MeshCentral/.test(text)));
    const ready = packTroubleshoot({ operating_system: "Windows 11", organization_status: "active", mesh_node_id: "node//a", consent_at: "2026-10-10T00:00:00.000Z", reachability: "online" });
    assert.equal(ready.canRemote, true);
    assert.ok(ready.playbooks.every((book) => book.available));
  });
});

describe("staff remote desk", () => {
  let server;
  let ctx;
  let listener;
  let deviceId;

  before(async () => {
    server = await startServer();
    ctx = await bootstrap(server.base);
    listener = net.createServer((socket) => socket.end());
    await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const created = await ctx.admin.post("/api/devices", {
      organizationId: ctx.orgA,
      name: "Workshop PC",
      address: "127.0.0.1",
      checkPort: listener.address().port,
      operatingSystem: "Windows 11",
    });
    deviceId = created.data.device.id;
  });

  after(async () => {
    if (listener.listening) await new Promise((resolve) => listener.close(resolve));
    await server.close();
  });

  test("customers cannot diagnose, list the remote desk or read staff notes", async () => {
    assert.equal((await ctx.custA.post(`/api/devices/${deviceId}/diagnose`)).status, 403);
    assert.equal((await ctx.custA.get("/api/devices/remote")).status, 403);
    assert.equal((await ctx.custA.post(`/api/devices/${deviceId}/findings`, { body: "x" })).status, 403);
    assert.deepEqual((await ctx.custA.get(`/api/devices/${deviceId}`)).data.findings, []);
    assert.equal((await ctx.custA.get(`/api/devices/${deviceId}`)).data.troubleshoot, null);
  });

  test("admin can diagnose from the OSVIA server and record a finding", async () => {
    const pack = await ctx.admin.get(`/api/devices/${deviceId}/troubleshoot`);
    assert.equal(pack.status, 200);
    assert.equal(pack.data.family, "windows");
    assert.ok(pack.data.commands.length > 3);

    const diag = await ctx.admin.post(`/api/devices/${deviceId}/diagnose`);
    assert.equal(diag.status, 200);
    assert.equal(diag.data.from, "OSVIA server");
    assert.match(diag.data.notice, /not readings from inside/);
    const extra = diag.data.ports.find((p) => p.port === listener.address().port);
    assert.equal(extra.open, true);

    const note = await ctx.admin.post(`/api/devices/${deviceId}/findings`, { kind: "finding", body: "Print spooler was stopped. Started it." });
    assert.equal(note.status, 200);
    const detail = await ctx.admin.get(`/api/devices/${deviceId}`);
    assert.equal(detail.data.findings[0].body, "Print spooler was stopped. Started it.");
    assert.equal((await ctx.custB.get(`/api/devices/${deviceId}/troubleshoot`)).status, 403);
  });

  test("the remote desk lists a consented MeshCentral agent and hides it from customers", async () => {
    server.db.prepare("UPDATE devices SET mesh_node_id = 'node//workshop' WHERE id = ?").run(deviceId);
    await ctx.custA.post(`/api/devices/${deviceId}/consent`, { confirm: true });
    const desk = await ctx.tech.get("/api/devices/remote");
    assert.equal(desk.status, 200);
    const item = desk.data.items.find((row) => row.id === deviceId);
    assert.equal(item.managed, true);
    assert.equal(item.consent, true);
    assert.equal(typeof desk.data.meshConfigured, "boolean");
    assert.ok(desk.data.total >= 1);
    assert.ok(desk.data.items.some((row) => row.id === deviceId));
  });

  test("small clock skew is tolerated but far-future agent timestamps are not called fresh", async () => {
    server.db.prepare("UPDATE devices SET source = 'meshcentral', last_checked = ? WHERE id = ?").run(new Date(Date.now() + 60000).toISOString(), deviceId);
    const skewed = await ctx.admin.get(`/api/devices/${deviceId}`);
    assert.equal(skewed.data.device.statusFreshness, "fresh");
    let desk = await ctx.tech.get("/api/devices/remote");
    assert.equal(desk.data.items.find((row) => row.id === deviceId).agentFresh, true);

    server.db.prepare("UPDATE devices SET last_checked = ? WHERE id = ?").run(new Date(Date.now() + 5 * 60000).toISOString(), deviceId);
    const future = await ctx.admin.get(`/api/devices/${deviceId}`);
    assert.equal(future.data.device.statusFreshness, "stale");
    desk = await ctx.tech.get("/api/devices/remote");
    assert.equal(desk.data.items.find((row) => row.id === deviceId).agentFresh, false);

    server.db.prepare("UPDATE devices SET last_checked = ? WHERE id = ?").run(new Date().toISOString(), deviceId);
  });

  test("the dashboard check reaches this server and stays inside the organization", async () => {
    const stranger = await fetch(`${server.base}/api/tools/check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ host: "127.0.0.1" }) });
    assert.equal(stranger.status, 401);
    const other = await ctx.custB.post("/api/tools/check", { host: "https://127.0.0.1/admin" });
    assert.equal(other.status, 403);
    const own = await ctx.custA.post("/api/tools/check", { host: "127.0.0.1" });
    assert.equal(own.status, 200);
    assert.equal(own.data.host, "127.0.0.1");
    assert.equal(own.data.ping.ok, true);
    assert.ok(["go", "watch", "stop"].includes(own.data.readiness.state));
    assert.ok(own.data.readiness.steps.some((step) => step.name === "Name"));
    assert.ok(own.data.devices.some((item) => item.id === deviceId));
    const staff = await ctx.admin.post("/api/tools/check", { host: "printer.local:9100" });
    assert.equal(staff.status, 200);
    assert.equal(staff.data.host, "printer.local");
  });

  test("Remote desk lists devices that have no MeshCentral agent yet", async () => {
    const created = await ctx.admin.post("/api/devices", { organizationId: ctx.orgA, name: "Reception laptop" });
    const desk = await ctx.admin.get("/api/devices/remote");
    assert.equal(desk.status, 200);
    const item = desk.data.items.find((row) => row.id === created.data.device.id);
    assert.equal(item.managed, false);
    assert.match(item.nextStep, /MeshCentral/);
    assert.ok(desk.data.needAgent >= 1);
  });
});
