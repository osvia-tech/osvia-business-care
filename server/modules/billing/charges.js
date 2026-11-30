import { isStaff } from "../../auth.js";
import { assertEnum, pageParams } from "../../validate.js";
import { billingScope, requireBillingAccess } from "./common.js";

const CHARGE_TYPES = ["levy", "rent", "water", "electricity", "sinking_fund", "penalty", "other"];
const CHARGE_STATUSES = ["draft", "issued", "paid", "void"];

export function mapCharge(row, today = new Date().toISOString().slice(0, 10)) {
  return {
    reference: row.reference || row.charge_type.replaceAll("_", " "),
    propertyName: row.property_name || "",
    unitNumber: row.unit_number || "",
    residentName: row.resident_name || "",
    chargeType: row.charge_type,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    amount: row.amount_ugx,
    dueDate: row.due_date,
    overdue: row.status === "issued" && row.due_date < today,
    status: row.status,
    invoiceNumber: row.invoice_number || "",
    invoicedAt: row.invoiced_at || null,
  };
}

function listCharges({ db, actor, url }) {
  requireBillingAccess(actor);
  const { page, limit, offset } = pageParams(url);
  const scope = billingScope(actor, url, "c");
  const where = [scope.sql];
  const args = [...scope.args];
  if (!isStaff(actor)) where.push("c.status IN ('issued', 'paid')");
  const status = url.searchParams.get("status");
  if (status) {
    where.push("c.status = ?");
    args.push(assertEnum(status, CHARGE_STATUSES, "status"));
  }
  const chargeType = url.searchParams.get("chargeType");
  if (chargeType) {
    where.push("c.charge_type = ?");
    args.push(assertEnum(chargeType, CHARGE_TYPES, "charge type"));
  }
  if (url.searchParams.get("overdue") === "yes") {
    where.push("c.status = 'issued' AND c.due_date < ?");
    args.push(new Date().toISOString().slice(0, 10));
  }
  const clause = where.join(" AND ");
  const from = `FROM property_charges c
    JOIN properties p ON p.id = c.property_id
    LEFT JOIN property_units u ON u.id = c.unit_id
    LEFT JOIN property_residents r ON r.id = c.resident_id
    LEFT JOIN invoices i ON i.id = c.invoice_id`;
  const total = db.prepare(`SELECT COUNT(*) AS n ${from} WHERE ${clause}`).get(...args).n;
  const rows = db.prepare(`SELECT c.*, p.name AS property_name, u.unit_number, r.name AS resident_name, i.number AS invoice_number
    ${from} WHERE ${clause} ORDER BY c.due_date DESC, c.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  return { items: rows.map((row) => mapCharge(row)), page, pageSize: limit, total };
}

export const routes = [
  ["GET", "/api/billing/charges", listCharges],
];
