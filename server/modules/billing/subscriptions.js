import { assertOrgAccess, requireOperationalOrg, requireRole } from "../../auth.js";
import { SUBSCRIPTION_STATUSES } from "../../constants.js";
import { audit, transaction } from "../../db.js";
import { HttpError } from "../../errors.js";
import { assertEnum, assertId, nullableText, optionalText } from "../../validate.js";
import { customerAdminIds, notifyUsers, staffIds } from "../../notify.js";
import { mustOrg } from "../organizations.js";
import { requireBillingAccess, subscriptionEvent } from "./common.js";

function changeSubscription({ db, actor, params, body }) {
  requireRole(actor, "admin");
  const org = mustOrg(db, params.id);
  const planId = body.planId === undefined ? org.plan_id : (body.planId ? assertId(body.planId, "Plan") : null);
  if (planId && !db.prepare("SELECT 1 FROM service_plans WHERE id = ?").get(planId)) throw new HttpError(400, "Choose a valid plan.");
  let status = org.subscription_status;
  if (body.status !== undefined) {
    status = assertEnum(body.status, SUBSCRIPTION_STATUSES, "subscription status");
    if (status === "active" && org.subscription_status !== "active") {
      throw new HttpError(400, "A subscription becomes active only when a payment for its invoice is verified.");
    }
  }
  const note = nullableText(body.note, 300, "Note");
  transaction(db, () => {
    db.prepare("UPDATE organizations SET plan_id = ?, subscription_status = ? WHERE id = ?").run(planId, status, org.id);
    subscriptionEvent(db, org.id, org.subscription_status, status, planId, actor.id, note || (planId !== org.plan_id ? "Plan changed" : null));
    audit(db, actor.id, "subscription.update", "organization", org.id, org.id, {
      changes: { plan_id: [org.plan_id, planId], subscription_status: [org.subscription_status, status] },
      reason: note,
    }, actor.ip);
    if (status !== org.subscription_status) {
      notifyUsers(db, customerAdminIds(db, org.id), { title: `Subscription ${status.replace("_", " ")}`, body: note || "Your OSVIA subscription status changed.", kind: "billing", link: "billing" });
    }
  });
  return { ok: true };
}

function requestPlan({ db, actor, body }) {
  requireRole(actor, "customer_admin");
  requireOperationalOrg(db, actor);
  const planId = assertId(body.planId, "Plan");
  const plan = db.prepare("SELECT * FROM service_plans WHERE id = ? AND active = 1").get(planId);
  if (!plan) throw new HttpError(400, "Choose an available plan.");
  const org = mustOrg(db, actor.organizationId);
  transaction(db, () => {
    subscriptionEvent(db, org.id, org.subscription_status, "requested", planId, actor.id, optionalText(body.note, 300, "Note") || null);
    audit(db, actor.id, "subscription.request", "organization", org.id, org.id, { planId }, actor.ip);
    notifyUsers(db, staffIds(db, ["admin"]), { title: `${org.name} requested the ${plan.name} plan`, body: "Assign the plan and issue an invoice from the organization's billing page.", kind: "billing", link: `organizations/${org.id}` });
  });
  return { ok: true, message: "OSVIA has your request and will issue an invoice." };
}

function subscriptionHistory({ db, actor, params }) {
  requireBillingAccess(actor);
  assertOrgAccess(actor, Number(params.id));
  const rows = db.prepare(`
    SELECT e.*, p.name AS plan_name, u.name AS actor_name FROM subscription_events e
    LEFT JOIN service_plans p ON p.id = e.plan_id LEFT JOIN users u ON u.id = e.actor_id
    WHERE e.organization_id = ? ORDER BY e.id DESC LIMIT 100
  `).all(params.id);
  return { items: rows.map((event) => ({
    id: event.id, fromStatus: event.from_status, toStatus: event.to_status,
    planName: event.plan_name || "", actorName: event.actor_name || "System",
    note: event.note || "", createdAt: event.created_at,
  })) };
}

export const routes = [
  ["POST", "/api/billing/request-plan", requestPlan],
  ["POST", "/api/organizations/:id/subscription", changeSubscription],
  ["GET", "/api/organizations/:id/subscription-events", subscriptionHistory],
];
