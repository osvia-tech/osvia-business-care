import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import { transaction } from "../../db.js";
import {
  addDays, addMonths, assertDate, assertEnum, assertId, assertText, likePattern,
  nullableText, nowIso, optionalDate, pageParams,
} from "../../validate.js";
import {
  FINDING_SEVERITIES, FINDING_STATUSES, INSPECTION_RESULTS, INSPECTION_TYPES,
  assertOrgScope, auditWrite, orgFilter, parentOrg, requirePropertyStaff, sameOrgId, today, writePatch,
} from "./common.js";

const INSPECTION_STATUSES = ["scheduled", "in_progress", "completed", "overdue", "cancelled"];
const FREQUENCIES = ["weekly", "monthly", "quarterly", "annual", "meter"];

function parseChecklist(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normaliseItems(value) {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map((item) => typeof item === "string" ? { label: item } : item).filter((item) => item && String(item.label || "").trim());
  return String(value).split(/\r?\n/).map((label) => ({ label: label.trim() })).filter((item) => item.label);
}

function nextDue(frequency, interval, from = today()) {
  const step = Math.max(1, Number(interval) || 1);
  if (frequency === "weekly") return addDays(from, 7 * step);
  if (frequency === "monthly") return addMonths(from, step);
  if (frequency === "quarterly") return addMonths(from, 3 * step);
  if (frequency === "annual") return addMonths(from, 12 * step);
  return from;
}

function listPlans(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { name: "j.name", category: "j.category", frequency: "j.frequency" }, "name");
  const filter = orgFilter(ctx.actor, ctx.url, "j.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  if (ctx.url.searchParams.get("active") === "active") where.push("j.active = 1");
  if (q) {
    const pattern = likePattern(q);
    where.push("(j.name LIKE ? ESCAPE '\\' OR j.instructions LIKE ? ESCAPE '\\')");
    args.push(pattern, pattern);
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM job_plans j ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`SELECT j.* FROM job_plans j ${clause} ORDER BY ${orderBy || "j.name ASC"}, j.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => ({
    id: row.id, organizationId: row.organization_id, name: row.name, category: row.category,
    frequency: row.frequency, interval: row.interval_value, instructions: row.instructions || "",
    checklist: parseChecklist(row.checklist_json), active: row.active === 1,
    createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  return { items, page, pageSize: limit, total };
}

function planFields(ctx) {
  return [
    ["name", "name", (v) => assertText(v, "Plan name", 160)],
    ["category", "category", (v) => assertText(v, "Category", 80)],
    ["frequency", "frequency", (v) => assertEnum(v, FREQUENCIES, "frequency")],
    ["interval", "interval_value", (v) => {
      const value = Number(v);
      if (!Number.isInteger(value) || value < 1 || value > 52) throw new HttpError(400, "Interval must be a whole number from 1 to 52.");
      return value;
    }],
    ["instructions", "instructions", (v) => nullableText(v, 4000, "Instructions")],
    ["checklist", "checklist_json", (v) => JSON.stringify(normaliseItems(v).map((item) => ({ label: String(item.label).slice(0, 300) })))],
    ["active", "active", (v) => (v === true || v === 1 || v === "1" || v === "true" || v === "on" ? 1 : 0)],
  ];
}

function createPlan(ctx) {
  requirePropertyStaff(ctx.actor);
  const organizationId = Number(ctx.body.organizationId || (ctx.url.searchParams.get("organizationId") || 0));
  if (!Number.isInteger(organizationId) || organizationId < 1) throw new HttpError(400, "Choose an organization.");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const name = assertText(ctx.body.name, "Plan name", 160);
  if (ctx.db.prepare("SELECT 1 FROM job_plans WHERE organization_id = ? AND name = ?").get(organizationId, name)) throw new HttpError(400, "A plan with that name already exists.");
  const fields = planFields(ctx);
  const defaults = { active: 1, interval: 1, category: "maintenance", frequency: "monthly", checklist: "[]" };
  const values = fields.map(([key, , convert]) => ctx.body[key] === undefined ? (defaults[key] ?? null) : convert(ctx.body[key]));
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO job_plans (organization_id, name, category, frequency, interval_value, instructions, checklist_json, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(organizationId, name, ...values.slice(1), now, now);
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.job_plan.create", "job_plan", id, organizationId, { name });
  return reply(201, { id, organizationId });
}

function updatePlan(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM job_plans WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Plan not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const changed = writePatch(ctx.db, "job_plans", row, ctx.body, planFields(ctx), ctx.actor, "property.job_plan.update", "job_plan");
  return { ok: true, changed };
}

const INSPECTION_SELECT = `
  SELECT i.*, p.name AS property_name, rm.name AS room_name, a.name AS asset_name, u.name AS inspector_name
  FROM inspections i
  LEFT JOIN properties p ON p.id = i.property_id
  LEFT JOIN property_rooms rm ON rm.id = i.room_id
  LEFT JOIN facility_assets a ON a.id = i.asset_id
  LEFT JOIN users u ON u.id = i.inspected_by
`;

function mapInspection(row) {
  return {
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name || "",
    roomId: row.room_id, roomName: row.room_name || "", assetId: row.asset_id, assetName: row.asset_name || "",
    title: row.title, type: row.inspection_type, dueDate: row.due_date, status: row.status, score: row.score,
    statutory: row.statutory === 1, performedAt: row.performed_at, nextDue: row.next_due,
    inspectedBy: row.inspected_by, inspectorName: row.inspector_name || "", findingsSummary: row.findings_summary || "",
    notes: row.notes || "", createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function listInspections(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { title: "i.title", due: "i.due_date", status: "i.status", type: "i.inspection_type" }, "due");
  const filter = orgFilter(ctx.actor, ctx.url, "i.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const propertyId = ctx.url.searchParams.get("propertyId");
  if (propertyId) where.push("i.property_id = ?"), args.push(assertId(propertyId, "Property"));
  const status = ctx.url.searchParams.get("status");
  if (status) where.push("i.status = ?"), args.push(assertEnum(status, INSPECTION_STATUSES, "inspection status"));
  if (ctx.url.searchParams.get("statutory") === "yes") where.push("i.statutory = 1");
  if (q) {
    const pattern = likePattern(q);
    where.push("(i.title LIKE ? ESCAPE '\\' OR i.findings_summary LIKE ? ESCAPE '\\')");
    args.push(pattern, pattern);
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM inspections i ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`${INSPECTION_SELECT} ${clause} ORDER BY ${orderBy || "i.due_date ASC"}, i.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map(mapInspection);
  return { items, page, pageSize: limit, total };
}

function inspectionTargets(ctx, body) {
  let organizationId = null;
  let propertyId = null;
  let roomId = null;
  let assetId = null;
  if (body.propertyId) {
    propertyId = assertId(body.propertyId, "Property");
    organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  }
  if (body.roomId) {
    roomId = assertId(body.roomId, "Room");
    organizationId ||= parentOrg(ctx.db, "property_rooms", roomId, "Room");
    roomId = sameOrgId(ctx.db, "property_rooms", roomId, organizationId, "Room");
  }
  if (body.assetId) {
    assetId = assertId(body.assetId, "Asset");
    organizationId ||= parentOrg(ctx.db, "facility_assets", assetId, "Asset");
    assetId = sameOrgId(ctx.db, "facility_assets", assetId, organizationId, "Asset");
  }
  if (!organizationId) throw new HttpError(400, "Choose a property, room or asset for this inspection.");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  return { organizationId, propertyId, roomId, assetId };
}

function insertInspection(ctx, body, targets, plan = null) {
  const now = nowIso();
  const items = normaliseItems(body.items ?? (plan ? parseChecklist(plan.checklist_json) : []));
  const findings = Array.isArray(body.findings) ? body.findings : [];
  return transaction(ctx.db, () => {
    const info = ctx.db.prepare(`INSERT INTO inspections (organization_id, property_id, room_id, asset_id, title, inspection_type,
      due_date, status, statutory, performed_at, next_due, inspected_by, findings_summary, notes, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      targets.organizationId, targets.propertyId, targets.roomId, targets.assetId,
      assertText(body.title, "Inspection title", 160),
      assertEnum(body.type ?? plan?.category ?? "routine", INSPECTION_TYPES, "inspection type"),
      assertDate(body.dueDate, "Due date"), assertEnum(body.status ?? "scheduled", INSPECTION_STATUSES, "inspection status"),
      body.statutory ? 1 : 0, optionalDate(body.performedAt, "Performed at"), optionalDate(body.nextDue, "Next due"),
      body.inspectedBy ? assertId(body.inspectedBy, "Inspector") : null,
      nullableText(body.findingsSummary, 2000, "Findings summary"), nullableText(body.notes, 2000, "Notes"),
      ctx.actor.id, now, now,
    );
    const id = Number(info.lastInsertRowid);
    for (const item of items) {
      ctx.db.prepare("INSERT INTO inspection_items (organization_id, inspection_id, label, result, note, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(targets.organizationId, id, String(item.label).slice(0, 300),
          item.result ? assertEnum(item.result, INSPECTION_RESULTS, "item result") : "pending",
          nullableText(item.note, 1000, "Item note"), now);
    }
    for (const finding of findings) {
      ctx.db.prepare(`INSERT INTO inspection_findings (organization_id, inspection_id, title, severity, status, due_date, owner_id, corrective_action, evidence_note, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        targets.organizationId, id, assertText(finding.title, "Finding title", 200),
        assertEnum(finding.severity ?? "medium", FINDING_SEVERITIES, "finding severity"),
        assertEnum(finding.status ?? "open", FINDING_STATUSES, "finding status"),
        optionalDate(finding.dueDate, "Finding due date"), finding.ownerId ? assertId(finding.ownerId, "Owner") : null,
        nullableText(finding.correctiveAction, 2000, "Corrective action"), nullableText(finding.evidenceNote, 2000, "Evidence note"), now, now,
      );
    }
    auditWrite(ctx, "property.inspection.create", "inspection", id, targets.organizationId, { title: body.title, planId: plan?.id || null });
    return id;
  });
}

function createInspection(ctx) {
  requirePropertyStaff(ctx.actor);
  const targets = inspectionTargets(ctx, ctx.body);
  const id = insertInspection(ctx, ctx.body, targets);
  return reply(201, { id, organizationId: targets.organizationId });
}

function createFromPlan(ctx) {
  requirePropertyStaff(ctx.actor);
  const plan = ctx.db.prepare("SELECT * FROM job_plans WHERE id = ?").get(ctx.params.id);
  if (!plan) throw new HttpError(404, "Plan not found.");
  assertOrgScope(ctx.actor, ctx.url, plan.organization_id);
  if (plan.active !== 1) throw new HttpError(400, "This plan is inactive.");
  const body = {
    ...ctx.body,
    title: ctx.body.title || `${plan.name} · ${today()}`,
    type: ctx.body.type || plan.category,
    dueDate: ctx.body.dueDate || nextDue(plan.frequency, plan.interval_value),
    items: ctx.body.items ?? parseChecklist(plan.checklist_json),
  };
  const id = insertInspection(ctx, body, { organizationId: plan.organization_id, propertyId: null, roomId: null, assetId: null }, plan);
  return reply(201, { id, organizationId: plan.organization_id });
}

function updateInspection(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM inspections WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Inspection not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const fields = [
    ["title", "title", (v) => assertText(v, "Inspection title", 160)],
    ["type", "inspection_type", (v) => assertEnum(v, INSPECTION_TYPES, "inspection type")],
    ["dueDate", "due_date", (v) => assertDate(v, "Due date")],
    ["status", "status", (v) => assertEnum(v, INSPECTION_STATUSES, "inspection status")],
    ["score", "score", (v) => {
      const value = Number(v);
      if (!Number.isInteger(value) || value < 0 || value > 100) throw new HttpError(400, "Score must be a whole number from 0 to 100.");
      return value;
    }],
    ["performedAt", "performed_at", (v) => optionalDate(v, "Performed at")],
    ["nextDue", "next_due", (v) => optionalDate(v, "Next due")],
    ["inspectedBy", "inspected_by", (v) => v ? assertId(v, "Inspector") : null],
    ["findingsSummary", "findings_summary", (v) => nullableText(v, 2000, "Findings summary")],
    ["notes", "notes", (v) => nullableText(v, 2000, "Notes")],
  ];
  const changed = writePatch(ctx.db, "inspections", row, ctx.body, fields, ctx.actor, "property.inspection.update", "inspection");
  return { ok: true, changed };
}

function createFinding(ctx) {
  requirePropertyStaff(ctx.actor);
  const inspection = ctx.db.prepare("SELECT * FROM inspections WHERE id = ?").get(ctx.params.id);
  if (!inspection) throw new HttpError(404, "Inspection not found.");
  assertOrgScope(ctx.actor, ctx.url, inspection.organization_id);
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO inspection_findings (organization_id, inspection_id, title, severity, status, due_date, owner_id, corrective_action, evidence_note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    inspection.organization_id, inspection.id, assertText(ctx.body.title, "Finding title", 200),
    assertEnum(ctx.body.severity ?? "medium", FINDING_SEVERITIES, "finding severity"),
    assertEnum(ctx.body.status ?? "open", FINDING_STATUSES, "finding status"),
    optionalDate(ctx.body.dueDate, "Finding due date"), ctx.body.ownerId ? assertId(ctx.body.ownerId, "Owner") : null,
    nullableText(ctx.body.correctiveAction, 2000, "Corrective action"), nullableText(ctx.body.evidenceNote, 2000, "Evidence note"), now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.inspection.finding.create", "inspection_finding", id, inspection.organization_id, { inspectionId: inspection.id });
  return reply(201, { id, organizationId: inspection.organization_id });
}

function listFindings(ctx) {
  requirePropertyStaff(ctx.actor);
  const { page, limit, offset, orderBy } = pageParams(ctx.url, { title: "f.title", due: "f.due_date", status: "f.status", severity: "f.severity" }, "due");
  const filter = orgFilter(ctx.actor, ctx.url, "f.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  if (ctx.url.searchParams.get("status")) where.push("f.status = ?"), args.push(assertEnum(ctx.url.searchParams.get("status"), FINDING_STATUSES, "finding status"));
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM inspection_findings f ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`SELECT f.*, i.title AS inspection_title FROM inspection_findings f JOIN inspections i ON i.id = f.inspection_id
    ${clause} ORDER BY ${orderBy || "f.due_date ASC"}, f.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => ({
    id: row.id, organizationId: row.organization_id, inspectionId: row.inspection_id, inspectionTitle: row.inspection_title,
    title: row.title, severity: row.severity, status: row.status, dueDate: row.due_date, ownerId: row.owner_id,
    correctiveAction: row.corrective_action || "", evidenceNote: row.evidence_note || "", closedAt: row.closed_at,
    createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  return { items, page, pageSize: limit, total };
}

function updateFinding(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM inspection_findings WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Finding not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const fields = [
    ["title", "title", (v) => assertText(v, "Finding title", 200)],
    ["severity", "severity", (v) => assertEnum(v, FINDING_SEVERITIES, "finding severity")],
    ["status", "status", (v) => assertEnum(v, FINDING_STATUSES, "finding status")],
    ["dueDate", "due_date", (v) => optionalDate(v, "Finding due date")],
    ["ownerId", "ownerId", (v) => v ? assertId(v, "Owner") : null],
    ["correctiveAction", "corrective_action", (v) => nullableText(v, 2000, "Corrective action")],
    ["evidenceNote", "evidence_note", (v) => nullableText(v, 2000, "Evidence note")],
  ];
  const status = ctx.body.status === undefined ? row.status : assertEnum(ctx.body.status, FINDING_STATUSES, "finding status");
  if (status === "closed") ctx.db.prepare("UPDATE inspection_findings SET closed_at = ? WHERE id = ?").run(nowIso(), row.id);
  else if (row.closed_at) ctx.db.prepare("UPDATE inspection_findings SET closed_at = NULL WHERE id = ?").run(row.id);
  const changed = writePatch(ctx.db, "inspection_findings", row, ctx.body, fields, ctx.actor, "property.inspection.finding.update", "inspection_finding");
  return { ok: true, changed };
}

function listItems(ctx) {
  requirePropertyStaff(ctx.actor);
  const { orderBy } = pageParams(ctx.url, { item: "i.label", result: "i.result", inspection: "p.title" }, "item");
  const filter = orgFilter(ctx.actor, ctx.url, "i.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  const inspectionId = ctx.url.searchParams.get("inspectionId");
  if (inspectionId) where.push("i.inspection_id = ?"), args.push(assertId(inspectionId, "Inspection"));
  const result = ctx.url.searchParams.get("result");
  if (result) where.push("i.result = ?"), args.push(assertEnum(result, INSPECTION_RESULTS, "item result"));
  const clause = `WHERE ${where.join(" AND ")}`;
  const items = ctx.db.prepare(`SELECT i.*, p.title AS inspection_title FROM inspection_items i
    JOIN inspections p ON p.id = i.inspection_id ${clause} ORDER BY ${orderBy || "i.label ASC"}, i.id LIMIT 200`).all(...args).map((row) => ({
    id: row.id, organizationId: row.organization_id, inspectionId: row.inspection_id, inspectionTitle: row.inspection_title,
    label: row.label, result: row.result, note: row.note || "", createdAt: row.created_at,
  }));
  return { items, total: items.length };
}

function updateItem(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM inspection_items WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Checklist item not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const result = assertEnum(ctx.body.result, INSPECTION_RESULTS, "item result");
  const note = ctx.body.note === undefined ? row.note : nullableText(ctx.body.note, 1000, "Item note");
  ctx.db.prepare("UPDATE inspection_items SET result = ?, note = ? WHERE id = ? AND organization_id = ?")
    .run(result, note, row.id, row.organization_id);
  auditWrite(ctx, "property.inspection.item.update", "inspection_item", row.id, row.organization_id, { result });
  return { ok: true };
}

function inspectionSummary(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.url.searchParams.get("propertyId"), "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const inspections = ctx.db.prepare("SELECT status, COUNT(*) AS n FROM inspections WHERE organization_id = ? AND property_id = ? GROUP BY status").all(organizationId, propertyId);
  const findings = ctx.db.prepare("SELECT severity, COUNT(*) AS n FROM inspection_findings f JOIN inspections i ON i.id = f.inspection_id WHERE f.organization_id = ? AND i.property_id = ? AND f.status <> 'closed' GROUP BY severity").all(organizationId, propertyId);
  return {
    asOf: nowIso(),
    inspections: Object.fromEntries(inspections.map((row) => [row.status, row.n])),
    openFindings: Object.fromEntries(findings.map((row) => [row.severity, row.n])),
    overdue: ctx.db.prepare("SELECT COUNT(*) AS n FROM inspections WHERE organization_id = ? AND property_id = ? AND status IN ('scheduled','in_progress') AND due_date < ?").get(organizationId, propertyId, today()).n,
  };
}

export const routes = [
  ["GET", "/api/property/inspections/plans", listPlans],
  ["GET", "/api/property/inspections", listInspections],
  ["GET", "/api/property/inspections/findings", listFindings],
  ["GET", "/api/property/inspections/items", listItems],
  ["GET", "/api/property/inspections/summary", inspectionSummary],
  ["POST", "/api/property/inspections/plans", createPlan],
  ["POST", "/api/property/inspections", createInspection],
  ["POST", "/api/property/inspections/:id/findings", createFinding],
  ["POST", "/api/property/inspections/from-plan/:id", createFromPlan],
  ["PATCH", "/api/property/inspections/plans/:id", updatePlan],
  ["PATCH", "/api/property/inspections/:id", updateInspection],
  ["PATCH", "/api/property/inspections/findings/:id", updateFinding],
  ["PATCH", "/api/property/inspections/items/:id", updateItem],
];
