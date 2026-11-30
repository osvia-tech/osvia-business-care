import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { bootstrap, Client, startServer } from "./helpers.js";

let env;
let ctx;

before(async () => {
  env = await startServer();
  ctx = await bootstrap(env.base);
});

after(async () => {
  await env.close();
});

describe("staff server metrics", () => {
  test("administrators receive real OSVIA server measurements", async () => {
    const res = await ctx.admin.get("/api/system/metrics");
    assert.equal(res.status, 200);
    assert.equal(res.data.scope, "osvia_server");
    assert.ok(Date.parse(res.data.measuredAt));
    assert.ok(res.data.process.uptimeSeconds >= 0);
    assert.ok(res.data.host.cpuCount >= 1);
    assert.ok(res.data.host.memory.totalMb > 0);
    assert.equal(res.data.network.measured, false);
    assert.match(res.data.network.detail, /not sampled/);
    assert.ok(!JSON.stringify(res.data).includes("SIMULATED"));
  });

  test("technicians may read metrics, customers and anonymous visitors may not", async () => {
    assert.equal((await ctx.tech.get("/api/system/metrics")).status, 200);
    assert.equal((await ctx.custA.get("/api/system/metrics")).status, 403);
    assert.equal((await new Client(env.base).get("/api/system/metrics")).status, 401);
  });
});

describe("audit summary", () => {
  test("administrators see grouped privileged activity", async () => {
    const res = await ctx.admin.get("/api/audit/summary");
    assert.equal(res.status, 200);
    assert.ok(res.data.total >= 1);
    assert.ok(Array.isArray(res.data.actions));
    assert.ok(Array.isArray(res.data.actors));
    assert.ok(Array.isArray(res.data.organizations));
    assert.ok(res.data.privileged);
    assert.ok(Date.parse(res.data.generatedAt));
  });

  test("customer administrators see only their organization's visible events", async () => {
    const res = await ctx.custA.get("/api/audit/summary");
    assert.equal(res.status, 200);
    assert.ok(res.data.actions.every((item) => !/^(login\.|logout|sessions\.|password\.|mfa\.|meshcentral\.)/.test(item.key)));
    assert.ok(res.data.organizations.every((item) => item.id === null || item.id === ctx.orgA));
  });
});
