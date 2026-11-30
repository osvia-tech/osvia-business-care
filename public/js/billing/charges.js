import { api, badge, button, dataTable, formDialog, h, orgOptions, toast } from "../core.js";
import { moneyText } from "./shared.js";

const CHARGE_TYPES = ["levy", "rent", "water", "electricity", "sinking_fund", "penalty", "other"];

export async function invoiceChargesDialog(onDone) {
  const [data, organizations] = await Promise.all([
    api("GET", "/api/property/utilities/charges?status=issued&uninvoiced=1&limit=100"),
    orgOptions(),
  ]);
  if (!data.items.length) {
    toast("There are no issued property charges waiting to be invoiced.");
    return;
  }
  const fields = [
    { type: "note", label: "Choose the organization, then select its charges. Draft charges and charges already on an invoice are not listed." },
    { name: "organizationId", label: "Organization", type: "select", required: true, options: organizations },
    ...data.items.map((charge) => ({
      name: `charge_${charge.id}`,
      type: "checkbox",
      label: `${charge.organizationName} · ${charge.reference || charge.chargeType.replaceAll("_", " ")} · ${charge.propertyName}${charge.unitNumber ? ` / Unit ${charge.unitNumber}` : ""} · ${moneyText(charge.amountUgx)} · due ${charge.dueDate}`,
      value: false,
    })),
    { name: "description", label: "Invoice description (optional)", max: 300, full: true },
    { name: "dueDate", label: "Invoice due date (optional)", type: "date", help: "Leave empty for the standard payment term." },
  ];
  formDialog("Invoice property charges", fields, async (values, close) => {
    const chargeIds = Object.entries(values)
      .filter(([name, checked]) => name.startsWith("charge_") && checked === true)
      .map(([name]) => Number(name.slice("charge_".length)));
    if (!chargeIds.length) throw new Error("Select at least one charge.");
    const organizationId = Number(values.organizationId);
    if (!organizationId) throw new Error("Choose an organization.");
    const selected = data.items.filter((charge) => chargeIds.includes(charge.id));
    if (!selected.length) throw new Error("Select at least one charge.");
    if (selected.some((charge) => charge.organizationId !== organizationId)) throw new Error("All selected charges must belong to the chosen organization.");
    const body = { organizationId, chargeIds };
    if (values.description) body.description = values.description;
    if (values.dueDate) body.dueDate = values.dueDate;
    const result = await api("POST", "/api/billing/invoices/from-charges", body);
    close();
    toast(`${result.invoice.number} issued.`);
    onDone?.();
  }, { wide: true, submitLabel: "Issue invoice" });
}

export function chargesSection({ staff }) {
  const table = dataTable({
    columns: [
      {
        label: "Charge",
        render: (charge) => h("div", {},
          h("span", { class: "mono" }, charge.reference),
          h("small", { class: "muted block" }, `${charge.propertyName}${charge.unitNumber ? ` · Unit ${charge.unitNumber}` : ""}`)),
      },
      { label: "Resident", render: (charge) => charge.residentName || "—" },
      { label: "Type", render: (charge) => charge.chargeType.replaceAll("_", " ") },
      { label: "Period", render: (charge) => `${charge.periodStart} → ${charge.periodEnd}` },
      { label: "Amount", render: (charge) => moneyText(charge.amount) },
      { label: "Due", render: (charge) => `${charge.dueDate}${charge.overdue ? " · overdue" : ""}` },
      {
        label: "Status",
        render: (charge) => [charge.overdue ? badge("past_due", "Overdue") : badge(charge.status), charge.invoiceNumber ? h("small", { class: "muted block" }, `Invoice ${charge.invoiceNumber}`) : null],
      },
    ],
    filters: [
      { name: "status", label: "Status", value: "", options: [["", "All charges"], ["issued", "Issued"], ["paid", "Paid"], ["void", "Void"], ["draft", "Draft"]] },
      { name: "chargeType", label: "Type", value: "", options: [["", "All types"], ...CHARGE_TYPES.map((type) => [type, type.replaceAll("_", " ")])] },
      { name: "overdue", label: "Arrears", value: "", options: [["", "All"], ["yes", "Overdue only"]] },
    ],
    searchPlaceholder: null,
    load: (query) => api("GET", `/api/billing/charges?${query}`),
    emptyText: "No property charges recorded.",
  });
  return {
    el: table.el,
    actions: staff ? [button("Invoice charges", () => invoiceChargesDialog(() => table.refresh()), { kind: "primary", iconName: "plus" })] : [],
    refresh: () => table.refresh(),
  };
}
