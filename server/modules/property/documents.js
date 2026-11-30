import { isStaff } from "../../auth.js";
import { HttpError } from "../../errors.js";
import { reply } from "../../http.js";
import {
  assertEnum, assertId, assertText, likePattern, nullableText,
  nowIso, optionalDate, pageParams,
} from "../../validate.js";
import {
  DOCUMENT_ACCESS, DOCUMENT_CATEGORIES, assertOrgScope, auditWrite, orgFilter,
  parentOrg, requirePropertyStaff, residentForActor, sameOrgId, today, writePatch,
} from "./common.js";

const DOCUMENT_SELECT = `
  SELECT d.*, p.name AS property_name, u.unit_number, l.lease_number, v.name AS vendor_name
  FROM property_documents d
  LEFT JOIN properties p ON p.id = d.property_id
  LEFT JOIN property_units u ON u.id = d.unit_id
  LEFT JOIN leases l ON l.id = d.lease_id
  LEFT JOIN vendors v ON v.id = d.vendor_id
`;

function mapDocument(row) {
  return {
    id: row.id, organizationId: row.organization_id, propertyId: row.property_id, propertyName: row.property_name || "",
    unitId: row.unit_id, unitNumber: row.unit_number || "", leaseId: row.lease_id, leaseNumber: row.lease_number || "",
    vendorId: row.vendor_id, vendorName: row.vendor_name || "", title: row.title, category: row.category,
    reference: row.reference || "", version: row.version || "", accessRole: row.access_role,
    expiresAt: row.expires_at, notes: row.notes || "", uploadedBy: row.uploaded_by,
    createdAt: row.created_at, updatedAt: row.updated_at,
    expiringSoon: Boolean(row.expires_at && row.expires_at <= new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10)),
  };
}

function residentForList(ctx) {
  try {
    return residentForActor(ctx.db, ctx.actor);
  } catch {
    return null;
  }
}

function listDocuments(ctx) {
  const { page, limit, offset, q, orderBy } = pageParams(ctx.url, { title: "d.title", category: "d.category", expires: "d.expires_at", access: "d.access_role" }, "title");
  const filter = orgFilter(ctx.actor, ctx.url, "d.organization_id");
  const where = [filter.sql];
  const args = [...filter.args];
  let resident = null;
  if (!isStaff(ctx.actor)) {
    resident = residentForList(ctx);
    where.push("d.access_role IN ('community','resident','public')");
    if (resident) where.push("(d.unit_id IS NULL OR d.unit_id = ?)"), args.push(resident.unit_id);
    else where.push("1 = 0");
  }
  const propertyId = ctx.url.searchParams.get("propertyId");
  if (propertyId) where.push("d.property_id = ?"), args.push(assertId(propertyId, "Property"));
  const category = ctx.url.searchParams.get("category");
  if (category) where.push("d.category = ?"), args.push(assertEnum(category, DOCUMENT_CATEGORIES, "document category"));
  if (ctx.url.searchParams.get("expiring") === "yes") where.push("d.expires_at <= ?"), args.push(new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10));
  if (q) {
    const pattern = likePattern(q);
    where.push("(d.title LIKE ? ESCAPE '\\' OR d.reference LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')");
    args.push(...Array(3).fill(pattern));
  }
  const clause = `WHERE ${where.join(" AND ")}`;
  const total = ctx.db.prepare(`SELECT COUNT(*) AS n FROM property_documents d LEFT JOIN properties p ON p.id = d.property_id ${clause}`).get(...args).n;
  const items = ctx.db.prepare(`${DOCUMENT_SELECT} ${clause} ORDER BY ${orderBy || "d.title ASC"}, d.id LIMIT ? OFFSET ?`).all(...args, limit, offset).map(mapDocument);
  if (isStaff(ctx.actor)) return { items, page, pageSize: limit, total };
  return {
    items: items.map(({ id, organizationId, propertyId, unitId, leaseId, vendorId, uploadedBy, ...safe }) => safe),
    page, pageSize: limit, total,
  };
}

function documentTargets(ctx, body) {
  let organizationId = null;
  const propertyId = body.propertyId ? assertId(body.propertyId, "Property") : null;
  const unitId = body.unitId ? assertId(body.unitId, "Unit") : null;
  const leaseId = body.leaseId ? assertId(body.leaseId, "Lease") : null;
  const vendorId = body.vendorId ? assertId(body.vendorId, "Vendor") : null;
  if (propertyId) organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  if (unitId) {
    organizationId ||= parentOrg(ctx.db, "property_units", unitId, "Unit");
    unitId = sameOrgId(ctx.db, "property_units", unitId, organizationId, "Unit");
  }
  if (leaseId) {
    organizationId ||= parentOrg(ctx.db, "leases", leaseId, "Lease");
    leaseId = sameOrgId(ctx.db, "leases", leaseId, organizationId, "Lease");
  }
  if (vendorId) {
    organizationId ||= parentOrg(ctx.db, "vendors", vendorId, "Vendor");
    vendorId = sameOrgId(ctx.db, "vendors", vendorId, organizationId, "Vendor");
  }
  if (!organizationId) throw new HttpError(400, "Attach this document to a property, unit, lease or vendor.");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  return { organizationId, propertyId, unitId, leaseId, vendorId };
}

function createDocument(ctx) {
  requirePropertyStaff(ctx.actor);
  const targets = documentTargets(ctx, ctx.body);
  const now = nowIso();
  const info = ctx.db.prepare(`INSERT INTO property_documents (organization_id, property_id, unit_id, lease_id, vendor_id, title,
    category, reference, version, access_role, expires_at, notes, uploaded_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    targets.organizationId, targets.propertyId, targets.unitId, targets.leaseId, targets.vendorId,
    assertText(ctx.body.title, "Document title", 200),
    assertEnum(ctx.body.category ?? "other", DOCUMENT_CATEGORIES, "document category"),
    nullableText(ctx.body.reference, 160, "Reference"), nullableText(ctx.body.version, 40, "Version"),
    assertEnum(ctx.body.accessRole ?? "staff", DOCUMENT_ACCESS, "document access"),
    optionalDate(ctx.body.expiresAt, "Expiry date"), nullableText(ctx.body.notes, 2000, "Notes"),
    ctx.actor.id, now, now,
  );
  const id = Number(info.lastInsertRowid);
  auditWrite(ctx, "property.document.create", "property_document", id, targets.organizationId, { title: ctx.body.title, accessRole: ctx.body.accessRole || "staff" });
  return reply(201, { id, organizationId: targets.organizationId });
}

function updateDocument(ctx) {
  requirePropertyStaff(ctx.actor);
  const row = ctx.db.prepare("SELECT * FROM property_documents WHERE id = ?").get(ctx.params.id);
  if (!row) throw new HttpError(404, "Document not found.");
  assertOrgScope(ctx.actor, ctx.url, row.organization_id);
  const changed = writePatch(ctx.db, "property_documents", row, ctx.body, [
    ["title", "title", (v) => assertText(v, "Document title", 200)],
    ["category", "category", (v) => assertEnum(v, DOCUMENT_CATEGORIES, "document category")],
    ["reference", "reference", (v) => nullableText(v, 160, "Reference")],
    ["version", "version", (v) => nullableText(v, 40, "Version")],
    ["accessRole", "access_role", (v) => assertEnum(v, DOCUMENT_ACCESS, "document access")],
    ["expiresAt", "expires_at", (v) => optionalDate(v, "Expiry date")],
    ["notes", "notes", (v) => nullableText(v, 2000, "Notes")],
  ], ctx.actor, "property.document.update", "property_document");
  return { ok: true, changed };
}

function documentSummary(ctx) {
  requirePropertyStaff(ctx.actor);
  const propertyId = assertId(ctx.url.searchParams.get("propertyId"), "Property");
  const organizationId = parentOrg(ctx.db, "properties", propertyId, "Property");
  assertOrgScope(ctx.actor, ctx.url, organizationId);
  const byCategory = ctx.db.prepare("SELECT category, COUNT(*) AS n FROM property_documents WHERE organization_id = ? AND property_id = ? GROUP BY category").all(organizationId, propertyId);
  return {
    asOf: today(), documents: byCategory.reduce((sum, row) => sum + row.n, 0),
    byCategory: Object.fromEntries(byCategory.map((row) => [row.category, row.n])),
    expiringSoon: ctx.db.prepare("SELECT COUNT(*) AS n FROM property_documents WHERE organization_id = ? AND property_id = ? AND expires_at BETWEEN ? AND ?")
      .get(organizationId, propertyId, today(), new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10)).n,
  };
}

export const routes = [
  ["GET", "/api/property/documents", listDocuments],
  ["GET", "/api/property/documents/summary", documentSummary],
  ["POST", "/api/property/documents", createDocument],
  ["PATCH", "/api/property/documents/:id", updateDocument],
];
