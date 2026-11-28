import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { bootstrap, startServer } from "./helpers.js";

let server;
let users;
let captured;

before(async () => {
  process.env.OPENAI_API_KEY = "test-key-never-return-this";
  process.env.OPENAI_MODEL = "gpt-5.6-luna";
  server = await startServer({
    openAIFetch: async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      return { ok: true, status: 200, json: async () => ({ output: [{ type: "message", content: [{ type: "output_text", text: "D01 is stale; check it before treating it as offline." }] }] }) };
    },
  });
  users = await bootstrap(server.base);
  const now = new Date().toISOString();
  server.db.prepare(`INSERT INTO devices (organization_id, name, operating_system, serial_number, address, reachability, source, operational_status, last_checked, created_at)
    VALUES (?, 'PRIVATE-HOST-NAME', 'Windows 11', 'SERIAL-DO-NOT-SEND', '203.0.113.10', 'offline', 'manual', 'in_service', ?, ?)`).run(users.orgA, new Date(Date.now() - 120000).toISOString(), now);
  server.db.prepare(`INSERT INTO monitors (organization_id, name, type, target, active, status, interval_seconds, last_checked_at, last_error, created_at)
    VALUES (?, 'PRIVATE-SITE-NAME', 'http', 'https://private.example.test/path', 1, 'down', 60, ?, 'HTTP 503', ?)`).run(users.orgA, now, now);
  server.db.prepare(`INSERT INTO monitors (organization_id, name, type, target, active, status, interval_seconds, last_checked_at, last_error, created_at)
    VALUES (?, 'STALE-SITE-NAME', 'http', 'https://stale.example.test/', 1, 'up', 60, ?, NULL, ?)`).run(users.orgB, new Date(Date.now() - 20 * 60000).toISOString(), now);
  server.db.prepare(`INSERT INTO monitors (organization_id, name, type, target, active, status, interval_seconds, last_checked_at, last_error, created_at)
    VALUES (?, 'PAUSED-SITE-NAME', 'http', 'https://paused.example.test/', 0, 'down', 60, ?, 'HTTP 503', ?)`).run(users.orgA, now, now);
});

after(async () => {
  await server?.close();
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_MODEL;
});

describe("AI operations triage", () => {
  test("staff get fresh/stale-aware fleet facts and customers are denied", async () => {
    const overview = await users.admin.get("/api/ai/overview");
    assert.equal(overview.status, 200);
    assert.equal(overview.data.devices.stale, 1);
    assert.equal(overview.data.devices.offline, 0);
    assert.equal(overview.data.devices.issues[0].state, "stale");
    const denied = await users.custA.get("/api/ai/overview");
    assert.equal(denied.status, 403);
  });

  test("administrators configure OpenAI in the dashboard without exposing the key", async () => {
    const key = "dashboard-key-never-return-this";
    const before = await users.admin.get("/api/settings/ai-provider");
    assert.equal(before.status, 200);
    assert.equal(before.data.source, "server environment");
    const saved = await users.admin.patch("/api/settings/ai-provider", { apiKey: key, model: "gpt-5.6-luna" });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.source, "dashboard");
    assert.equal(JSON.stringify(saved.data).includes(key), false);
    const stored = server.db.prepare("SELECT value FROM settings WHERE key = 'openai_api_key'").get().value;
    assert.notEqual(stored, key);
    assert.ok(stored.startsWith("v1:"));
    assert.equal((await users.admin.post("/api/settings/ai-provider/test")).data.ok, true);
    const audit = server.db.prepare("SELECT detail FROM audit_events WHERE action = 'settings.ai_provider.update' ORDER BY id DESC LIMIT 1").get();
    assert.equal((audit.detail || "").includes(key), false);
    assert.equal((await users.tech.get("/api/settings/ai-provider")).status, 403);
    assert.equal((await users.custA.get("/api/settings/ai-provider")).status, 403);
  });

  test("calls Responses API with anonymized status evidence and no execution tools", async () => {
    const result = await users.admin.post("/api/ai/triage", { question: "What should I verify?" });
    assert.equal(result.status, 200);
    assert.match(result.data.analysis, /D01 is stale/);
    assert.equal(captured.url, "https://api.openai.com/v1/responses");
    assert.equal(captured.options.headers.Authorization, "Bearer dashboard-key-never-return-this");
    assert.equal(captured.body.store, false);
    assert.equal(captured.body.tools, undefined);
    assert.match(captured.body.input, /D01/);
    assert.doesNotMatch(captured.body.input, /PRIVATE-HOST-NAME|SERIAL-DO-NOT-SEND|private\.example\.test|203\.0\.113\.10/);
    const audit = server.db.prepare("SELECT action, detail FROM audit_events WHERE action = 'ai.triage'").get();
    assert.equal(audit.action, "ai.triage");
    assert.doesNotMatch(audit.detail || "", /What should I verify\?/);
  });

  test("monitor summary API includes stale and down statuses and rejects customer access", async () => {
    const staff = await users.admin.get("/api/monitoring/summary");
    assert.equal(staff.status, 200);
    assert.ok(staff.data.monitors.down >= 1);
    assert.ok(staff.data.monitors.stale >= 1);
    assert.ok(staff.data.monitors.paused >= 1);
    assert.equal(staff.data.monitors.total, 3);
    const orgA = await users.admin.get(`/api/monitoring/summary?organizationId=${users.orgA}`);
    assert.equal(orgA.data.monitors.total, 2);
    const down = await users.admin.get("/api/monitors?status=down");
    assert.ok(down.data.items.some((monitor) => monitor.name === "PRIVATE-SITE-NAME"));
    assert.ok(down.data.items.every((monitor) => monitor.status === "down"));
    const stale = await users.admin.get("/api/monitors?status=stale&q=STALE-SITE-NAME");
    assert.deepEqual(stale.data.items.map((monitor) => monitor.name), ["STALE-SITE-NAME"]);
    const customer = await users.custA.get("/api/monitoring/summary");
    assert.equal(customer.status, 403);
  });
});
