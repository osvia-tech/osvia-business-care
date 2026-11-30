import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { bootstrap, startServer } from "./helpers.js";
import { billingJobs } from "../server/jobs.js";

let env;
let ctx;

const isoDay = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

before(async () => {
  env = await startServer();
  ctx = await bootstrap(env.base);
  await ctx.admin.post(`/api/organizations/${ctx.orgA}/approve`, {});
  await ctx.admin.post(`/api/organizations/${ctx.orgB}/approve`, {});
});

after(async () => {
  await env.close();
});

function seedProperty(orgId, email, prefix) {
  const db = env.db;
  const now = new Date().toISOString();
  const propertyId = Number(db.prepare("INSERT INTO properties (organization_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)").run(orgId, `${prefix} House`, now, now).lastInsertRowid);
  const buildingId = Number(db.prepare("INSERT INTO property_buildings (organization_id, property_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(orgId, propertyId, "Main block", now, now).lastInsertRowid);
  const floorId = Number(db.prepare("INSERT INTO property_floors (organization_id, building_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(orgId, buildingId, "Ground", now, now).lastInsertRowid);
  const unitId = Number(db.prepare("INSERT INTO property_units (organization_id, floor_id, unit_number, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(orgId, floorId, `${prefix}-1`, now, now).lastInsertRowid);
  const residentId = Number(db.prepare("INSERT INTO property_residents (organization_id, unit_id, name, email, resident_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'tenant', 'active', ?, ?)").run(orgId, unitId, `${prefix} Resident`, email, now, now).lastInsertRowid);
  const charge = (reference, amountUgx, status, dueDate) => Number(db.prepare(`
    INSERT INTO property_charges (organization_id, property_id, unit_id, resident_id, charge_type, period_start, period_end,
      amount_ugx, due_date, basis, status, reference, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'rent', ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?)
  `).run(orgId, propertyId, unitId, residentId, isoDay(-30), isoDay(0), amountUgx, dueDate, status, reference, null, now, now).lastInsertRowid);
  return {
    propertyId,
    issuedIds: [charge(`${prefix}-RENT-1`, 150000, "issued", isoDay(-2)), charge(`${prefix}-RENT-2`, 250000, "issued", isoDay(3))],
    draftId: charge(`${prefix}-DRAFT`, 999000, "draft", isoDay(5)),
  };
}

describe("billing and property charges", () => {
  test("customers see ID-free property bills and administrators invoice issued charges", async () => {
    const seed = seedProperty(ctx.orgA, "owner@alpha.test", "ALPHA");
    const bills = await ctx.custA.get("/api/billing/charges");
    assert.equal(bills.status, 200);
    assert.equal(bills.data.items.length, 2, "draft charges are not customer bills");
    for (const item of bills.data.items) {
      assert.equal(item.id, undefined, "customer bills do not expose internal IDs");
      assert.equal(item.organizationId, undefined);
      assert.ok(item.reference && item.propertyName && item.amount);
    }

    const denied = await ctx.custB.post("/api/invoices/from-charges", { organizationId: ctx.orgA, chargeIds: seed.issuedIds });
    assert.equal(denied.status, 403);
    const crossOrg = await ctx.admin.post("/api/invoices/from-charges", { organizationId: ctx.orgB, chargeIds: seed.issuedIds });
    assert.equal(crossOrg.status, 400);
    const withDraft = await ctx.admin.post("/api/invoices/from-charges", { organizationId: ctx.orgA, chargeIds: [...seed.issuedIds, seed.draftId] });
    assert.equal(withDraft.status, 400);

    const created = await ctx.admin.post("/api/invoices/from-charges", { organizationId: ctx.orgA, chargeIds: seed.issuedIds, description: "Alpha rent arrears" });
    assert.equal(created.status, 201);
    const invoice = created.data.invoice;
    assert.equal(invoice.amount, 400000);
    assert.equal(invoice.linkedCharges, 2);
    assert.equal(invoice.planName, "", "property invoices do not claim a service plan");
    const uninvoiced = await ctx.admin.get("/api/property/utilities/charges?status=issued&uninvoiced=1&limit=100");
    assert.equal(uninvoiced.status, 200);
    assert.equal(uninvoiced.data.items.some((charge) => seed.issuedIds.includes(charge.id)), false, "invoiced charges are excluded from the picker");

    const linked = env.db.prepare("SELECT status, invoice_id FROM property_charges WHERE id IN (?, ?) ORDER BY id").all(...seed.issuedIds);
    assert.ok(linked.every((row) => row.invoice_id === invoice.id && row.status === "issued"));
    assert.equal(env.db.prepare("SELECT invoice_id FROM property_charges WHERE id = ?").get(seed.draftId).invoice_id, null);

    const duplicate = await ctx.admin.post("/api/invoices/from-charges", { organizationId: ctx.orgA, chargeIds: seed.issuedIds });
    assert.equal(duplicate.status, 400);

    const paid = await ctx.custA.post("/api/payments", { invoiceId: invoice.id, amount: 400000, method: "bank_transfer", reference: "ALPHA-RENT-BANK-1" });
    assert.equal(paid.status, 201);
    const duplicateReference = await ctx.custA.post("/api/payments", { amount: 400000, method: "bank_transfer", reference: "ALPHA-RENT-BANK-1" });
    assert.equal(duplicateReference.status, 409);
    const blockedVoid = await ctx.admin.post(`/api/invoices/${invoice.id}/void`, { reason: "Trying to clear arrears" });
    assert.equal(blockedVoid.status, 400);

    const verified = await ctx.admin.post(`/api/payments/${paid.data.payment.id}/verify`, { confirmReceived: true, reconciliationNote: "Bank statement 12 Oct, line 8" });
    assert.equal(verified.status, 200);
    assert.equal(env.db.prepare("SELECT status FROM invoices WHERE id = ?").get(invoice.id).status, "paid");
    assert.equal(env.db.prepare("SELECT status FROM property_charges WHERE id IN (?, ?) AND status != 'paid'").get(...seed.issuedIds), undefined);
    assert.equal(env.db.prepare("SELECT subscription_status FROM organizations WHERE id = ?").get(ctx.orgA).subscription_status, "unpaid", "paying property charges does not activate the IT subscription");

    const receipt = await ctx.custA.get(`/api/payments/${paid.data.payment.id}/receipt`);
    assert.equal(receipt.status, 200);
    assert.match(receipt.headers.get("content-type"), /application\/pdf/);
  });

  test("a service invoice activates the plan only after the full payment is verified", async () => {
    const plan = (await ctx.admin.get("/api/plans")).data.items.find((item) => item.tier === "basic");
    const assigned = await ctx.admin.post(`/api/organizations/${ctx.orgB}/subscription`, { planId: plan.id });
    assert.equal(assigned.status, 200);
    const forced = await ctx.admin.post(`/api/organizations/${ctx.orgB}/subscription`, { status: "active" });
    assert.equal(forced.status, 400);

    const created = await ctx.admin.post("/api/invoices", { organizationId: ctx.orgB, planId: plan.id, amount: 50000, dueDate: isoDay(7) });
    assert.equal(created.status, 201);
    const invoice = created.data.invoice;
    const partial = await ctx.custB.post("/api/payments", { invoiceId: invoice.id, amount: 20000, method: "mobile_money_manual", reference: "BRAVO-PARTIAL-1" });
    assert.equal(partial.status, 201);
    const partialVerify = await ctx.admin.post(`/api/payments/${partial.data.payment.id}/verify`, { confirmReceived: true, reconciliationNote: "MoMo statement line 3" });
    assert.equal(partialVerify.status, 200);
    assert.equal(env.db.prepare("SELECT status FROM invoices WHERE id = ?").get(invoice.id).status, "issued");
    const overBalance = await ctx.custB.post("/api/payments", { invoiceId: invoice.id, amount: 50001, method: "mobile_money_manual", reference: "BRAVO-OVER-1" });
    assert.equal(overBalance.status, 400);
    const forgedOverpayment = Number(env.db.prepare(`
      INSERT INTO payments (organization_id, invoice_id, amount_ugx, currency, method, reference, status, recorded_by, created_at)
      VALUES (?, ?, 50000, 'UGX', 'cash', 'BRAVO-OVER-2', 'pending', ?, ?)
    `).run(ctx.orgB, invoice.id, (await ctx.admin.get("/api/me")).data.user.id, new Date().toISOString()).lastInsertRowid);
    const blockedVerify = await ctx.admin.post(`/api/payments/${forgedOverpayment}/verify`, { confirmReceived: true, reconciliationNote: "Cash counted twice" });
    assert.equal(blockedVerify.status, 400);

    const balance = await ctx.custB.post("/api/payments", { invoiceId: invoice.id, amount: 30000, method: "mobile_money_manual", reference: "BRAVO-BALANCE-1" });
    assert.equal(balance.status, 201);
    const rejected = await ctx.admin.post(`/api/payments/${balance.data.payment.id}/reject`, { reason: "Reference did not appear on the statement" });
    assert.equal(rejected.status, 200);
    const corrected = await ctx.custB.post("/api/payments", { invoiceId: invoice.id, amount: 30000, method: "mobile_money_manual", reference: "BRAVO-BALANCE-2" });
    assert.equal(corrected.status, 201);
    assert.equal(env.db.prepare("SELECT status FROM invoices WHERE id = ?").get(invoice.id).status, "issued");

    const finalVerify = await ctx.admin.post(`/api/payments/${corrected.data.payment.id}/verify`, { confirmReceived: true, reconciliationNote: "MoMo statement line 9" });
    assert.equal(finalVerify.status, 200);
    const final = env.db.prepare("SELECT status FROM invoices WHERE id = ?").get(invoice.id);
    assert.equal(final.status, "paid");
    assert.equal(env.db.prepare("SELECT COALESCE(SUM(amount_ugx), 0) AS n FROM payments WHERE invoice_id = ? AND status = 'verified'").get(invoice.id).n, 50000);
    const org = env.db.prepare("SELECT subscription_status, plan_id, renewal_date FROM organizations WHERE id = ?").get(ctx.orgB);
    assert.equal(org.subscription_status, "active");
    assert.equal(org.plan_id, plan.id);
    assert.ok(org.renewal_date);
  });

  test("billing summary reports invoice and property arrears without tenant leakage", async () => {
    const mine = await ctx.custB.get("/api/billing/summary");
    assert.equal(mine.status, 200);
    assert.ok(mine.data.propertyCharges.count >= 0);
    assert.equal(mine.data.organizationId, ctx.orgB);

    const summary = await ctx.admin.get(`/api/billing/summary?organizationId=${ctx.orgA}`);
    assert.equal(summary.data.organizationId, ctx.orgA);
    assert.equal(summary.data.propertyCharges.paid, 400000);
    const cross = await ctx.custA.get(`/api/billing/summary?organizationId=${ctx.orgB}`);
    assert.equal(cross.data.organizationId, ctx.orgA, "a customer cannot select another organization's summary");

    const month = new Date().toISOString().slice(0, 7);
    const report = await ctx.custA.get(`/api/reports/monthly?month=${month}`);
    assert.equal(report.status, 200);
    assert.equal(report.data.billing.propertyChargesPaid, 400000);
    assert.equal(report.data.billing.propertyChargesDue, 0);
  });

  test("overdue property charges raise arrears notices without changing the charge", async () => {
    const seed = seedProperty(ctx.orgB, "owner@bravo.test", "BRAVO");
    const before = env.db.prepare("SELECT status FROM property_charges WHERE id = ?").get(seed.issuedIds[0]).status;
    const changed = billingJobs(env.db);
    assert.equal(typeof changed, "number");
    const notice = env.db.prepare("SELECT n.*, u.organization_id FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.marker LIKE ? ORDER BY n.id DESC LIMIT 1").get(`property-charge-overdue:${seed.issuedIds[0]}:%`);
    assert.ok(notice, "an issued overdue charge raises a notification");
    assert.equal(notice.organization_id, ctx.orgB);
    assert.equal(env.db.prepare("SELECT status FROM property_charges WHERE id = ?").get(seed.issuedIds[0]).status, before);
  });
});
