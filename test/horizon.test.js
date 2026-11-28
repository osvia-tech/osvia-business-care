import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { aheadFor, comingFailures } from "../server/horizon.js";
import { bootstrap, startServer } from "./helpers.js";

describe("coming failures", () => {
  test("keeps the nearest deadlines and drops dates beyond the window", () => {
    const now = Date.parse("2026-10-19T12:00:00.000Z");
    const items = comingFailures([
      { at: "2026-12-31T00:00:00.000Z", title: "far" },
      { at: "2026-10-20T12:00:00.000Z", title: "tomorrow" },
      { at: "2026-10-18T12:00:00.000Z", title: "yesterday" },
      { at: "not-a-date", title: "bad" },
    ], now, { withinDays: 45, limit: 8 });
    assert.deepEqual(items.map((item) => item.title), ["yesterday", "tomorrow"]);
    assert.equal(items[0].overdue, true);
    assert.equal(items[1].overdue, false);
  });
});

describe("dashboard horizon", () => {
  let ctx;
  let people;
  before(async () => {
    ctx = await startServer();
    people = await bootstrap(ctx.base);
  });
  after(async () => { await ctx.close(); });

  test("staff see a warranty that is about to end, and another company does not", async () => {
    const created = await people.admin.post("/api/devices", { organizationId: people.orgA, name: "Front desk PC", warrantyExpiry: "2026-10-20" });
    assert.equal(created.status, 201);
    const dash = await people.admin.get("/api/dashboard");
    assert.equal(dash.status, 200);
    const hit = dash.data.ahead.find((item) => item.title === "Front desk PC warranty");
    assert.ok(hit);
    assert.equal(hit.href, `#/devices/${created.data.device.id}`);
    assert.equal(hit.kind, "warranty");
    const other = await people.custB.get("/api/dashboard");
    assert.equal(other.data.ahead.some((item) => item.title === "Front desk PC warranty"), false);
  });

  test("a customer user only sees a warranty on a device assigned to them", async () => {
    const created = await people.admin.post("/api/devices", { organizationId: people.orgA, name: "Shared printer", warrantyExpiry: "2026-10-21" });
    assert.equal(created.status, 201);
    const user = await people.userA.get("/api/dashboard");
    assert.equal(user.data.ahead.some((item) => item.title === "Shared printer warranty"), false);
    const users = await people.admin.get(`/api/users?organizationId=${people.orgA}`);
    const assignee = users.data.items.find((item) => item.email === "user@alpha.test");
    const assigned = await people.admin.patch(`/api/devices/${created.data.device.id}`, { assignedUserId: assignee.id });
    assert.equal(assigned.status, 200);
    const again = await people.userA.get("/api/dashboard");
    assert.equal(again.data.ahead.some((item) => item.kind === "warranty" && item.title === "Shared printer warranty"), true);
  });

  test("aheadFor reads the same rows the dashboard uses", () => {
    const actor = { id: 1, role: "admin", organizationId: null };
    const rows = aheadFor(ctx.db, actor, Date.parse("2026-10-19T12:00:00.000Z"));
    assert.ok(rows.some((item) => item.title === "Front desk PC warranty"));
  });
});
