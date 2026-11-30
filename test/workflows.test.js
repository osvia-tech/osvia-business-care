import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { totpCode } from "../server/security.js";
import { bootstrap, Client, PASSWORD, startServer } from "./helpers.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");

let env;
let ctx;

before(async () => {
  env = await startServer();
  ctx = await bootstrap(env.base);
});

after(async () => {
  await env.close();
});

describe("authentication", () => {
  test("setup only works once", async () => {
    const res = await new Client(env.base).post("/api/setup", { name: "X", email: "x@osvia.test", password: PASSWORD });
    assert.equal(res.status, 403);
  });

  test("wrong password is rejected without revealing which part was wrong", async () => {
    const res = await new Client(env.base).post("/api/login", { email: "admin@osvia.test", password: "wrong-password-1" });
    assert.equal(res.status, 401);
    assert.match(res.data.error, /Email or password/);
  });

  test("when staff MFA is required, ordinary tools enforce enrollment but Remote Desk is exempt", async () => {
    const res = await ctx.admin.post("/api/invitations", { role: "technician", email: "new-tech@osvia.test" });
    const fresh = new Client(env.base);
    await fresh.post("/api/invitations/accept", { token: res.data.link.split("/#/invite/")[1], name: "New Tech", password: PASSWORD });
    const blocked = await fresh.get("/api/dashboard");
    assert.equal(blocked.status, 403);
    assert.match(blocked.data.error, /two-factor/);
    const me = await fresh.get("/api/me");
    assert.equal(me.status, 200);
    assert.equal(me.data.mustEnrollMfa, true);
    const device = (await ctx.custA.post("/api/devices", { name: "Remote desk MFA exception PC" })).data.device;
    assert.equal((await ctx.custA.post(`/api/devices/${device.id}/consent`, { confirm: true })).status, 200);
    const meshKeys = ["MESHCENTRAL_URL", "MESHCTRL_PATH", "MESHCENTRAL_USER", "MESHCENTRAL_LOGINKEY_FILE"];
    const previous = Object.fromEntries(meshKeys.map((key) => [key, process.env[key]]));
    Object.assign(process.env, { MESHCENTRAL_URL: "https://mesh.example.test", MESHCTRL_PATH: "meshctrl.js", MESHCENTRAL_USER: "service-user", MESHCENTRAL_LOGINKEY_FILE: "test-key.txt" });
    const freshAt = new Date().toISOString();
    env.db.prepare("UPDATE devices SET mesh_node_id = 'node//mfa-exception', source = 'meshcentral', reachability = 'online', last_checked = ?, mesh_synced_at = ? WHERE id = ?").run(freshAt, freshAt, device.id);
    env.db.prepare("INSERT INTO integration_health (name, status, detail, checked_at) VALUES ('meshcentral', 'ok', 'MeshCentral verified healthy.', ?) ON CONFLICT(name) DO UPDATE SET status = excluded.status, detail = excluded.detail, checked_at = excluded.checked_at").run(freshAt);
    try {
      assert.equal((await fresh.get("/api/devices/remote")).status, 200);
      const remote = await fresh.post(`/api/devices/${device.id}/remote`, { reason: "Verify the Remote Desk MFA exception" });
      assert.equal(remote.status, 200);
      assert.equal((await fresh.get("/api/dashboard")).status, 403, "ordinary staff tools still require enrollment");
    } finally {
      for (const key of meshKeys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
    await fresh.enrollMfa();
    assert.equal((await fresh.get("/api/dashboard")).status, 200);
  });

  test("login with MFA requires a valid code", async () => {
    const client = new Client(env.base);
    const first = await client.post("/api/login", { email: "admin@osvia.test", password: PASSWORD });
    assert.equal(first.data.mfaRequired, true);
    assert.equal(client.cookie, "");
    const bad = await client.post("/api/login/mfa", { challenge: first.data.challenge, code: "000000" === totpCode(ctx.adminSecret) ? "111111" : "000000" });
    assert.equal(bad.status, 401);
    const good = await client.post("/api/login/mfa", { challenge: first.data.challenge, code: totpCode(ctx.adminSecret) });
    assert.equal(good.status, 200);
    assert.equal((await client.get("/api/dashboard")).status, 200);
    const stolenStart = await client.post("/api/login", { email: "admin@osvia.test", password: PASSWORD });
    const stolen = await client.call("POST", "/api/login/mfa", { challenge: stolenStart.data.challenge, code: totpCode(ctx.adminSecret) }, { headers: { "User-Agent": "another-browser" } });
    assert.equal(stolen.status, 401, "an MFA challenge cannot be completed from a different browser");
  });

  test("staff MFA is optional globally while accounts that opt in keep a login challenge", async () => {
    const off = await ctx.admin.patch("/api/settings", { staff_mfa_required: "0" });
    assert.equal(off.status, 200);
    const optedIn = new Client(env.base);
    const first = await optedIn.post("/api/login", { email: "admin@osvia.test", password: PASSWORD });
    assert.equal(first.data.mfaRequired, true, "an account that enabled MFA still gets a challenge");
    const verified = await optedIn.post("/api/login/mfa", { challenge: first.data.challenge, code: totpCode(ctx.adminSecret) });
    assert.equal(verified.status, 200);
    assert.equal((await optedIn.get("/api/dashboard")).status, 200);

    const invite = await ctx.admin.post("/api/invitations", { role: "technician", email: "optional-mfa@osvia.test" });
    const unenrolled = new Client(env.base);
    const accepted = await unenrolled.post("/api/invitations/accept", { token: invite.data.link.split("/#/invite/")[1], name: "Optional MFA", password: PASSWORD });
    assert.equal(accepted.status, 200);
    assert.equal((await unenrolled.get("/api/dashboard")).status, 200, "an account that did not enable MFA is not forced to enroll");

    const on = await ctx.admin.patch("/api/settings", { staff_mfa_required: "1" });
    assert.equal(on.status, 200);
    const again = await new Client(env.base).post("/api/login", { email: "admin@osvia.test", password: PASSWORD });
    assert.equal(again.data.mfaRequired, true);
  });

  test("state-changing requests need the CSRF token and same origin", async () => {
    const noToken = await fetch(`${env.base}/api/tickets`, { method: "POST", headers: { Cookie: ctx.custA.cookie, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(noToken.status, 403);
    const crossSite = await ctx.custA.call("POST", "/api/tickets", { title: "x", description: "y" }, { headers: { Origin: "https://evil.example" } });
    assert.equal(crossSite.status, 403);
  });

  test("password change keeps the current session and checks the old password", async () => {
    const wrong = await ctx.userA.post("/api/me/password", { currentPassword: "nope-nope-nope", newPassword: "Another-Pass-77" });
    assert.equal(wrong.status, 400);
  });
});

describe("tenant isolation", () => {
  let ticketA;
  let deviceA;

  before(async () => {
    ticketA = (await ctx.custA.post("/api/tickets", { title: "Printer jam", description: "The office printer jams.", category: "printer" })).data.ticket;
    deviceA = (await ctx.custA.post("/api/devices", { name: "Reception PC", assetTag: "A-001" })).data.device;
  });

  test("another organization cannot read records by id", async () => {
    assert.equal((await ctx.custB.get(`/api/tickets/${ticketA.id}`)).status, 404);
    assert.equal((await ctx.custB.get(`/api/devices/${deviceA.id}`)).status, 404);
    assert.equal((await ctx.custB.get(`/api/organizations/${ctx.orgA}`)).status, 404);
    assert.equal((await ctx.custB.post(`/api/tickets/${ticketA.id}/notes`, { body: "hi" })).status, 404);
  });

  test("lists only contain the caller's organization", async () => {
    const tickets = await ctx.custB.get(`/api/tickets?organizationId=${ctx.orgA}`);
    assert.equal(tickets.status, 200);
    assert.ok(tickets.data.items.every((t) => t.organizationId === ctx.orgB));
    const devices = await ctx.custB.get(`/api/devices?organizationId=${ctx.orgA}`);
    assert.ok(devices.data.items.every((d) => d.organizationId === ctx.orgB));
  });

  test("a customer cannot create records in another organization", async () => {
    const res = await ctx.custB.post("/api/tickets", { organizationId: ctx.orgA, title: "Sneaky", description: "Should land in Bravo" });
    assert.equal(res.status, 201);
    assert.equal(res.data.ticket.organizationId, ctx.orgB);
    const device = await ctx.custB.post("/api/tickets", { title: "Wrong device", description: "x", deviceId: deviceA.id });
    assert.equal(device.status, 400);
  });

  test("customer users only see their own tickets", async () => {
    await ctx.userA.post("/api/tickets", { title: "My laptop", description: "Slow" });
    const list = await ctx.userA.get("/api/tickets");
    assert.ok(list.data.items.length >= 1);
    assert.ok(list.data.items.every((t) => t.title === "My laptop"));
    assert.equal((await ctx.userA.get(`/api/tickets/${ticketA.id}`)).status, 404);
  });

  test("customers cannot use staff-only endpoints", async () => {
    assert.equal((await ctx.custA.patch(`/api/tickets/${ticketA.id}`, { status: "resolved" })).status, 403);
    assert.equal((await ctx.custA.post("/api/monitors", { organizationId: ctx.orgA, name: "x", type: "ping", target: "8.8.8.8" })).status, 400);
    assert.equal((await ctx.custA.patch(`/api/devices/${deviceA.id}`, { address: "10.0.0.5" })).status, 403);
    assert.equal((await ctx.custA.post("/api/invoices", { organizationId: ctx.orgA, amount: 1000 })).status, 403);
    assert.equal((await ctx.userA.get("/api/invoices")).status, 403);
    assert.equal((await ctx.custA.get("/api/settings")).status, 403);
    assert.equal((await ctx.custA.get("/api/system")).status, 403);
  });

  test("the customer audit view is limited to the organization", async () => {
    const res = await ctx.custA.get(`/api/audit?organizationId=${ctx.orgB}`);
    assert.equal(res.status, 200);
    assert.ok(res.data.items.every((a) => a.organizationId === ctx.orgA));
  });

  test("technicians cannot grant themselves other technicians' tickets", async () => {
    const other = await ctx.invite("technician", "tech2@osvia.test");
    await other.enrollMfa();
    const me = await other.get("/api/me");
    const res = await ctx.tech.patch(`/api/tickets/${ticketA.id}`, { assignedTo: me.data.user.id });
    assert.equal(res.status, 403);
  });
});

describe("ticket lifecycle", () => {
  test("moves through the full workflow with SLA pause and reopen", async () => {
    const created = await ctx.custA.post("/api/tickets", { title: "Email down", description: "Outlook will not send", priority: "high", category: "email" });
    assert.equal(created.status, 201);
    const ticket = created.data.ticket;
    assert.match(ticket.number, /^OBC-\d{6}$/);
    assert.equal(ticket.status, "new");

    const techMe = (await ctx.tech.get("/api/me")).data.user;
    let res = await ctx.tech.patch(`/api/tickets/${ticket.id}`, { assignedTo: techMe.id });
    assert.equal(res.data.ticket.status, "open");
    assert.equal(res.data.ticket.assignedTo, techMe.id);

    assert.equal((await ctx.tech.patch(`/api/tickets/${ticket.id}`, { status: "closed" })).status, 400);

    res = await ctx.tech.patch(`/api/tickets/${ticket.id}`, { status: "in_progress" });
    assert.ok(res.data.ticket.firstResponseAt);

    res = await ctx.tech.post(`/api/tickets/${ticket.id}/notes`, { kind: "note", body: "Internal: check the mail relay" });
    assert.equal(res.status, 201);
    assert.equal((await ctx.tech.post(`/api/tickets/${ticket.id}/notes`, { kind: "work_log", body: "Checked relay" })).status, 400);
    res = await ctx.tech.post(`/api/tickets/${ticket.id}/notes`, { kind: "work_log", body: "Checked relay", minutesSpent: 25 });
    assert.equal(res.data.ticket.minutesLogged, 25);

    const customerView = await ctx.custA.get(`/api/tickets/${ticket.id}`);
    assert.ok(customerView.data.notes.every((n) => n.visibility === "customer"));
    assert.equal(customerView.data.ticket.minutesLogged, undefined);

    res = await ctx.tech.patch(`/api/tickets/${ticket.id}`, { status: "pending_customer" });
    assert.equal(res.data.ticket.status, "pending_customer");

    res = await ctx.custA.post(`/api/tickets/${ticket.id}/notes`, { body: "Here is the error message." });
    assert.equal(res.data.ticket.status, "open");
    assert.equal(res.data.ticket.slaPaused, false);

    assert.equal((await ctx.tech.patch(`/api/tickets/${ticket.id}`, { status: "resolved" })).status, 400);
    res = await ctx.tech.patch(`/api/tickets/${ticket.id}`, { status: "resolved", resolutionSummary: "Reset the SMTP password." });
    assert.equal(res.data.ticket.status, "resolved");

    res = await ctx.custA.post(`/api/tickets/${ticket.id}/reopen`);
    assert.equal(res.data.ticket.status, "open");
    assert.equal(res.data.ticket.reopenedCount, 1);

    await ctx.tech.patch(`/api/tickets/${ticket.id}`, { status: "resolved" });
    res = await ctx.custA.post(`/api/tickets/${ticket.id}/close`);
    assert.equal(res.data.ticket.status, "closed");
    assert.equal((await ctx.custA.post(`/api/tickets/${ticket.id}/notes`, { body: "One more thing" })).status, 400);
    assert.equal((await ctx.tech.patch(`/api/tickets/${ticket.id}`, { status: "open" })).status, 403);

    const detail = await ctx.admin.get(`/api/tickets/${ticket.id}`);
    const statuses = detail.data.events.map((e) => e.toStatus);
    assert.deepEqual(statuses.filter((s, i) => s !== statuses[i - 1]), ["new", "open", "in_progress", "pending_customer", "open", "resolved", "open", "resolved", "closed"]);
  });
});

describe("attachments", () => {
  let ticket;
  before(async () => {
    ticket = (await ctx.custA.post("/api/tickets", { title: "Screen", description: "Screenshot attached" })).data.ticket;
  });

  async function upload(client, body, type, extra = {}) {
    return client.call("POST", `/api/tickets/${ticket.id}/attachments`, undefined, { rawBody: body, headers: { "Content-Type": type, "X-File-Name": "shot.png", ...extra } });
  }

  test("accepts images and rejects executables by content", async () => {
    const ok = await upload(ctx.custA, PNG, "image/png");
    assert.equal(ok.status, 201);
    assert.equal(ok.data.attachments.length, 1);
    const exe = await upload(ctx.custA, Buffer.from("MZ\x90\x00 this is not an image"), "image/png");
    assert.equal(exe.status, 415);
    const tooBig = await upload(ctx.custA, Buffer.alloc(5 * 1024 * 1024 + 10, 1), "image/png");
    assert.equal(tooBig.status, 413);
  });

  test("downloads are authorized and internal files stay internal", async () => {
    const internal = await upload(ctx.admin, PNG, "image/png", { "X-Visibility": "internal" });
    const files = internal.data.attachments;
    const customerFile = files.find((f) => f.visibility === "customer");
    const internalFile = files.find((f) => f.visibility === "internal");
    const download = await ctx.custA.raw("GET", `/api/attachments/${customerFile.id}`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "image/png");
    assert.match(download.headers.get("content-disposition"), /attachment/);
    assert.equal((await ctx.custB.raw("GET", `/api/attachments/${customerFile.id}`)).status, 404);
    assert.equal((await ctx.custA.raw("GET", `/api/attachments/${internalFile.id}`)).status, 404);
    const view = await ctx.custA.get(`/api/tickets/${ticket.id}`);
    assert.ok(view.data.attachments.every((f) => f.visibility === "customer"));
  });
});

describe("billing", () => {
  test("payments stay pending until an administrator verifies them", async () => {
    const plans = (await ctx.custA.get("/api/plans")).data.items;
    const business = plans.find((p) => p.name === "Business");
    const invoice = (await ctx.admin.post("/api/invoices", { organizationId: ctx.orgA, planId: business.id })).data.invoice;
    assert.match(invoice.number, /^INV-\d{4}-0001$/);
    assert.equal(invoice.amount, business.price);
    const second = (await ctx.admin.post("/api/invoices", { organizationId: ctx.orgB, amount: 5000, description: "Call-out" })).data.invoice;
    assert.match(second.number, /-0002$/);

    assert.equal((await ctx.admin.post(`/api/organizations/${ctx.orgA}/subscription`, { status: "active" })).status, 400);

    const recorded = await ctx.custA.post("/api/payments", { invoiceId: invoice.id, amount: business.price, method: "mobile_money_manual", reference: "MM-123456" });
    assert.equal(recorded.status, 201);
    assert.equal(recorded.data.payment.status, "pending");
    assert.equal((await ctx.custA.post("/api/payments", { invoiceId: invoice.id, amount: 1, method: "mobile_money_manual", reference: "MM-123456" })).status, 409);

    let summary = (await ctx.custA.get("/api/billing/summary")).data;
    assert.equal(summary.subscriptionStatus, "unpaid");
    assert.equal(summary.pendingPayments, 1);

    const paymentId = recorded.data.payment.id;
    assert.equal((await ctx.custA.post(`/api/payments/${paymentId}/verify`, { confirmReceived: true, reconciliationNote: "x" })).status, 403);
    assert.equal((await ctx.admin.post(`/api/payments/${paymentId}/verify`, { reconciliationNote: "x" })).status, 400);
    assert.equal((await ctx.custA.raw("GET", `/api/payments/${paymentId}/receipt`)).status, 400);

    const verified = await ctx.admin.post(`/api/payments/${paymentId}/verify`, { confirmReceived: true, reconciliationNote: "Matched MTN statement line 14" });
    assert.equal(verified.data.payment.status, "verified");
    assert.equal((await ctx.admin.post(`/api/payments/${paymentId}/reject`, { reason: "oops" })).status, 400);

    summary = (await ctx.custA.get("/api/billing/summary")).data;
    assert.equal(summary.subscriptionStatus, "active");
    assert.equal(summary.renewalDate, invoice.periodEnd);
    assert.equal(summary.outstanding, 0);
    const paid = (await ctx.custA.get(`/api/invoices/${invoice.id}`)).data.invoice;
    assert.equal(paid.status, "paid");

    const receipt = await ctx.custA.raw("GET", `/api/payments/${paymentId}/receipt`);
    assert.equal(receipt.status, 200);
    assert.equal(receipt.headers.get("content-type"), "application/pdf");
    assert.equal((await ctx.custB.raw("GET", `/api/invoices/${invoice.id}/pdf`)).status, 404);
    assert.equal((await ctx.admin.post(`/api/invoices/${invoice.id}/void`, { reason: "test" })).status, 400);
  });

  test("a rejected payment never activates anything", async () => {
    const invoice = (await ctx.admin.post("/api/invoices", { organizationId: ctx.orgB, amount: 20000 })).data.invoice;
    const pay = (await ctx.custB.post("/api/payments", { invoiceId: invoice.id, amount: 20000, method: "bank_transfer", reference: "BT-1" })).data.payment;
    const rejected = await ctx.admin.post(`/api/payments/${pay.id}/reject`, { reason: "Not on statement" });
    assert.equal(rejected.data.payment.status, "rejected");
    assert.equal((await ctx.custB.get("/api/billing/summary")).data.subscriptionStatus, "unpaid");
  });
});

describe("reports", () => {
  test("permissions and scoping", async () => {
    assert.equal((await ctx.userA.get("/api/reports/summary")).status, 403);
    const scoped = await ctx.custA.get(`/api/reports/summary?organizationId=${ctx.orgB}`);
    assert.equal(scoped.status, 200);
    assert.equal(scoped.data.organization, "Alpha");
    assert.equal(scoped.data.technicians, undefined);
    const staff = await ctx.admin.get("/api/reports/summary");
    assert.ok(Array.isArray(staff.data.technicians));
    assert.ok(staff.data.tickets.created >= 3);
  });

  test("PDF and CSV exports", async () => {
    const pdf = await ctx.custA.raw("GET", "/api/reports/summary.pdf");
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get("content-type"), "application/pdf");
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
    const csv = await ctx.custA.raw("GET", "/api/reports/tickets.csv");
    const bytes = Buffer.from(await csv.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const text = bytes.toString("utf8");
    assert.match(text, /^\uFEFFNumber,Organization/);
    assert.ok(!text.includes("Bravo"));
  });
});

describe("organization suspension", () => {
  test("suspension blocks sign-in and reactivation restores it", async () => {
    const client = new Client(env.base);
    assert.equal((await client.login("user@alpha.test")).status, 200);
    assert.equal((await ctx.admin.post(`/api/organizations/${ctx.orgA}/suspend`, { reason: "Unpaid" })).status, 200);
    assert.equal((await client.get("/api/me")).status, 401);
    const blocked = await new Client(env.base).login("user@alpha.test");
    assert.equal(blocked.status, 403);
    assert.equal((await ctx.admin.post(`/api/organizations/${ctx.orgA}/reactivate`)).status, 200);
    const again = new Client(env.base);
    assert.equal((await again.login("user@alpha.test")).status, 200);
    ctx.userA = again;
    ctx.custA = new Client(env.base);
    await ctx.custA.login("admin@alpha.test");
  });

  test("pending organizations can sign in but not open tickets", async () => {
    const client = new Client(env.base);
    const reg = await client.post("/api/register", { organizationName: "Charlie", contactName: "C", email: "c@charlie.test", password: PASSWORD });
    assert.equal(reg.status, 201);
    await client.login("c@charlie.test");
    const res = await client.post("/api/tickets", { title: "Help", description: "Help" });
    assert.equal(res.status, 403);
    assert.match(res.data.error, /reviewing/);
  });
});

describe("remote support", () => {
  test("an OSVIA administrator can record and revoke remote consent", async () => {
    const device = (await ctx.custA.post("/api/devices", { name: "Admin consent PC" })).data.device;
    const denied = await ctx.tech.post(`/api/devices/${device.id}/consent`, { confirm: true });
    assert.equal(denied.status, 403);
    const grant = await ctx.admin.post(`/api/devices/${device.id}/consent`, { confirm: true });
    assert.equal(grant.status, 200);
    assert.ok(grant.data.device.consentAt);
    const revoke = await ctx.admin.post(`/api/devices/${device.id}/consent/revoke`, { reason: "Admin cleanup" });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.data.device.consentAt, null);
  });

  test("requires a linked agent and customer consent, then records a ready session without an extra MFA check", async () => {
    const device = (await ctx.custA.post("/api/devices", { name: "Accounts PC" })).data.device;
    let res = await ctx.tech.post(`/api/devices/${device.id}/remote`, { reason: "Ticket follow-up" });
    assert.equal(res.status, 400);
    env.db.prepare("UPDATE devices SET mesh_node_id = 'node//abc$def' WHERE id = ?").run(device.id);
    res = await ctx.tech.post(`/api/devices/${device.id}/remote`, { reason: "Ticket follow-up" });
    assert.equal(res.status, 403);
    assert.match(res.data.error, /consent/);
    assert.equal((await ctx.custA.post(`/api/devices/${device.id}/consent`, { confirm: true })).status, 200);
    Object.assign(process.env, { MESHCENTRAL_URL: "https://mesh.example.test", MESHCTRL_PATH: "meshctrl.js", MESHCENTRAL_USER: "service-user", MESHCENTRAL_LOGINKEY_FILE: "test-key.txt" });
    const fresh = new Date().toISOString();
    env.db.prepare("UPDATE devices SET source = 'meshcentral', reachability = 'online', last_checked = ?, mesh_synced_at = ? WHERE id = ?").run(fresh, fresh, device.id);
    env.db.prepare("INSERT INTO integration_health (name, status, detail, checked_at) VALUES ('meshcentral', 'ok', 'MeshCentral verified healthy.', ?) ON CONFLICT(name) DO UPDATE SET status = excluded.status, detail = excluded.detail, checked_at = excluded.checked_at").run(fresh);
    const techAccount = (await ctx.tech.get("/api/me")).data;
    const techId = techAccount.user.id;
    const originalMfaVerified = techAccount.mfaVerified ? 1 : 0;
    const setSessionMfa = env.db.prepare("UPDATE sessions SET mfa_verified = ? WHERE user_id = ?");
    try {
      setSessionMfa.run(0, techId);
      assert.equal((await ctx.tech.post(`/api/devices/${device.id}/remote`, {})).status, 400);
      res = await ctx.tech.post(`/api/devices/${device.id}/remote`, { reason: "Install printer driver", mode: "desktop" });
      assert.equal(res.status, 200);
      assert.equal(res.data.url, "https://mesh.example.test/?gotonode=abc%24def&viewmode=11");
    } finally {
      setSessionMfa.run(originalMfaVerified, techId);
      for (const key of ["MESHCENTRAL_URL", "MESHCTRL_PATH", "MESHCENTRAL_USER", "MESHCENTRAL_LOGINKEY_FILE"]) delete process.env[key];
    }
    const detail = await ctx.custA.get(`/api/devices/${device.id}`);
    assert.equal(detail.data.remoteSessions.length, 1);
      assert.equal(detail.data.device.meshNodeId, undefined);
      const notes = await ctx.custA.get("/api/notifications");
      assert.ok(notes.data.items.some((n) => n.kind === "remote"));
    });
  });

describe("maintenance workflow", () => {
  function dayOffset(days) {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  test("summary and due filters remain scoped to each organization", async () => {
    const soon = await ctx.admin.post("/api/maintenance/schedules", {
      organizationId: ctx.orgA,
      title: "Pilot security update review",
      nextDue: dayOffset(3),
      intervalDays: 30,
    });
    const late = await ctx.admin.post("/api/maintenance/schedules", {
      organizationId: ctx.orgB,
      title: "Backup restore test",
      nextDue: dayOffset(-4),
    });
    assert.equal(soon.status, 201);
    assert.equal(late.status, 201);

    const all = await ctx.admin.get("/api/maintenance/summary");
    assert.equal(all.data.activeSchedules, 2);
    assert.equal(all.data.overdue, 1);
    assert.equal(all.data.dueSoon, 1);

    const scoped = await ctx.custB.get(`/api/maintenance/summary?organizationId=${ctx.orgA}`);
    assert.equal(scoped.data.activeSchedules, 1);
    assert.equal(scoped.data.overdue, 1);
    assert.equal(scoped.data.dueSoon, 0);

    const soonList = await ctx.admin.get("/api/maintenance/schedules?due=soon");
    assert.deepEqual(soonList.data.items.map((item) => item.id), [soon.data.schedule.id]);
    assert.equal(soonList.data.items[0].dueSoon, true);
    const lateList = await ctx.admin.get("/api/maintenance/schedules?due=overdue");
    assert.deepEqual(lateList.data.items.map((item) => item.id), [late.data.schedule.id]);
    assert.equal(lateList.data.items[0].daysOverdue, 4);
  });

  test("rejects invalid or future performed dates and records verification honestly", async () => {
    const invalidDate = await ctx.admin.post("/api/maintenance/schedules", {
      organizationId: ctx.orgA,
      title: "Invalid calendar date",
      nextDue: "2026-02-30",
    });
    assert.equal(invalidDate.status, 400);

    const planned = await ctx.admin.post("/api/maintenance/schedules", {
      organizationId: ctx.orgA,
      title: "Monthly endpoint care",
      nextDue: dayOffset(-5),
      intervalDays: 30,
    });
    assert.equal(planned.status, 201);

    const future = await ctx.admin.post(`/api/maintenance/schedules/${planned.data.schedule.id}/complete`, {
      summary: "Future work must not be logged as complete",
      performedAt: dayOffset(14),
      verificationStatus: "verified",
    });
    assert.equal(future.status, 400);

    const missingIssue = await ctx.admin.post(`/api/maintenance/schedules/${planned.data.schedule.id}/complete`, {
      summary: "A check found an issue",
      verificationStatus: "issue_found",
    });
    assert.equal(missingIssue.status, 400);

    const completed = await ctx.admin.post(`/api/maintenance/schedules/${planned.data.schedule.id}/complete`, {
      summary: "Installed updates and restarted the workstation",
      verificationStatus: "issue_found",
      verificationNote: "Post-restart network check still failed.",
      minutesSpent: 35,
    });
    assert.equal(completed.status, 200);
    assert.equal(completed.data.schedule.active, true);
    assert.equal(completed.data.schedule.nextDue, dayOffset(25));

    const records = await ctx.custA.get("/api/maintenance/records");
    const entry = records.data.items.find((item) => item.summary === "Installed updates and restarted the workstation");
    assert.equal(entry.verificationStatus, "issue_found");
    assert.equal(entry.verificationNote, "Post-restart network check still failed.");
    assert.equal(entry.minutesSpent, null, "customers do not receive staff time accounting");
    const notifications = await ctx.custA.get("/api/notifications");
    const notice = notifications.data.items.find((item) => item.title === "Maintenance completed: Monthly endpoint care");
    assert.match(notice.body, /Post-work check: issue found/i);
    assert.match(notice.body, /network check still failed/i);

    const summary = await ctx.admin.get(`/api/maintenance/summary?organizationId=${ctx.orgA}`);
    assert.equal(summary.data.completedLast30Days, 1);

    const unchecked = await ctx.tech.post("/api/maintenance/records", {
      organizationId: ctx.orgA,
      summary: "Work logged without a post-work check",
      performedAt: dayOffset(0),
    });
    assert.equal(unchecked.status, 201);
    const refreshedRecords = await ctx.custA.get("/api/maintenance/records");
    const uncheckedEntry = refreshedRecords.data.items.find((item) => item.summary === "Work logged without a post-work check");
    assert.equal(uncheckedEntry.verificationStatus, "not_checked");

    const futureRecord = await ctx.tech.post("/api/maintenance/records", {
      organizationId: ctx.orgA,
      summary: "Future standalone work",
      performedAt: dayOffset(14),
    });
    assert.equal(futureRecord.status, 400);
  });
});

describe("Remote Desk readiness", () => {
  test("requires a healthy bridge and fresh online MeshCentral agent status, and includes the full fleet", async () => {
    const keys = ["MESHCENTRAL_URL", "MESHCTRL_PATH", "MESHCENTRAL_USER", "MESHCENTRAL_LOGINKEY_FILE", "MESH_SYNC_MINUTES"];
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    Object.assign(process.env, {
      MESHCENTRAL_URL: "https://mesh.example.test",
      MESHCTRL_PATH: "meshctrl.js",
      MESHCENTRAL_USER: "service-user",
      MESHCENTRAL_LOGINKEY_FILE: "test-key.txt",
      MESH_SYNC_MINUTES: "1",
    });
    try {
      const device = (await ctx.custA.post("/api/devices", { name: "Remote readiness PC" })).data.device;
      assert.equal((await ctx.custA.post(`/api/devices/${device.id}/consent`, { confirm: true })).status, 200);
      const fresh = new Date().toISOString();
      const addFleetDevice = env.db.prepare("INSERT INTO devices (organization_id, name, created_at) VALUES (?, ?, ?)");
      for (let index = 0; index < 301; index += 1) addFleetDevice.run(ctx.orgA, `Remote fleet ${index}`, fresh);
      env.db.prepare("UPDATE devices SET mesh_node_id = 'node//readiness', source = 'meshcentral', management_status = 'agent_installed', reachability = 'online', last_checked = ?, mesh_synced_at = ? WHERE id = ?").run(fresh, fresh, device.id);
      env.db.prepare("INSERT INTO integration_health (name, status, detail, checked_at) VALUES ('meshcentral', 'ok', 'MeshCentral verified healthy.', ?) ON CONFLICT(name) DO UPDATE SET status = excluded.status, detail = excluded.detail, checked_at = excluded.checked_at").run(fresh);

      let response = await ctx.admin.get("/api/devices/remote");
      assert.equal(response.status, 200);
      let item = response.data.items.find((entry) => entry.id === device.id);
      assert.equal(item.agentFresh, true);
      assert.equal(item.ready, true);
      const fullCount = env.db.prepare("SELECT COUNT(*) AS n FROM devices WHERE archived_at IS NULL").get().n;
      assert.ok(fullCount > 300);
      assert.equal(response.data.total, fullCount, "Remote Desk count reflects all unarchived devices");

      env.db.prepare("UPDATE integration_health SET status = 'error', detail = 'MeshCentral unavailable.' WHERE name = 'meshcentral'").run();
      response = await ctx.admin.get("/api/devices/remote");
      item = response.data.items.find((entry) => entry.id === device.id);
      assert.equal(item.ready, false);
      assert.match(item.nextStep, /health check failed/i);
      assert.equal((await ctx.tech.post(`/api/devices/${device.id}/remote`, { reason: "Verify readiness" })).status, 503);

      env.db.prepare("UPDATE integration_health SET status = 'ok', detail = 'MeshCentral verified healthy.', checked_at = ? WHERE name = 'meshcentral'").run(new Date().toISOString());
      env.db.prepare("UPDATE devices SET reachability = 'offline', last_checked = ? WHERE id = ?").run(new Date().toISOString(), device.id);
      response = await ctx.admin.get("/api/devices/remote");
      item = response.data.items.find((entry) => entry.id === device.id);
      assert.equal(item.agentFresh, true);
      assert.equal(item.ready, false);
      assert.equal(item.blocked, "Agent is offline");
      assert.equal((await ctx.tech.post(`/api/devices/${device.id}/remote`, { reason: "Verify readiness" })).status, 409);

      env.db.prepare("UPDATE devices SET reachability = 'online', last_checked = ? WHERE id = ?").run(new Date(Date.now() - 121000).toISOString(), device.id);
      response = await ctx.admin.get("/api/devices/remote");
      item = response.data.items.find((entry) => entry.id === device.id);
      assert.equal(item.agentFresh, false);
      assert.equal(item.ready, false);
      assert.equal((await ctx.tech.post(`/api/devices/${device.id}/remote`, { reason: "Verify readiness" })).status, 409);

      env.db.prepare("UPDATE devices SET source = 'manual' WHERE id = ?").run(device.id);
      response = await ctx.admin.get("/api/devices/remote");
      item = response.data.items.find((entry) => entry.id === device.id);
      assert.equal(item.agentFresh, false, "manual status timestamps are not treated as MeshCentral agent syncs");
      assert.equal((await ctx.tech.post(`/api/devices/${device.id}/remote`, { reason: "Verify readiness" })).status, 409);
    } finally {
      for (const key of keys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  });
});
