import { requireRole } from "../../auth.js";
import { audit, changes } from "../../db.js";
import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import { nullableText } from "../../validate.js";
import { mapPlan, planFields } from "./common.js";

function listPlans({ db, actor }) {
  const rows = db.prepare(`SELECT * FROM service_plans ${actor.role === "admin" ? "" : "WHERE active = 1"} ORDER BY price_ugx`).all();
  return { items: rows.map(mapPlan) };
}

function createPlan({ db, actor, body }) {
  requireRole(actor, "admin");
  const fields = planFields(body);
  const keys = Object.keys(fields);
  const info = db.prepare(`INSERT INTO service_plans (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((key) => fields[key]));
  audit(db, actor.id, "plan.create", "service_plan", info.lastInsertRowid, null, { name: fields.name, price: fields.price_ugx }, actor.ip);
  return reply(201, { plan: mapPlan(db.prepare("SELECT * FROM service_plans WHERE id = ?").get(info.lastInsertRowid)) });
}

function updatePlan({ db, actor, params, body }) {
  requireRole(actor, "admin");
  const row = db.prepare("SELECT * FROM service_plans WHERE id = ?").get(params.id);
  if (!row) throw new HttpError(404, "Not found.");
  const fields = planFields(body, row);
  const keys = Object.keys(fields);
  db.prepare(`UPDATE service_plans SET ${keys.map((key) => `${key} = ?`).join(", ")} WHERE id = ?`).run(...keys.map((key) => fields[key]), row.id);
  audit(db, actor.id, "plan.update", "service_plan", row.id, null, { changes: changes(row, fields, keys), reason: nullableText(body.reason, 300, "Reason") }, actor.ip);
  return { plan: mapPlan(db.prepare("SELECT * FROM service_plans WHERE id = ?").get(row.id)) };
}

export const routes = [
  ["GET", "/api/plans", listPlans],
  ["POST", "/api/plans", createPlan],
  ["PATCH", "/api/plans/:id", updatePlan],
];
