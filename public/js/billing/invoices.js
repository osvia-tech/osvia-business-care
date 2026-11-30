import {
  api, badge, button, dataTable, download, fmtDate, formDialog, h,
  money, orgOptions, toast,
} from "../core.js";
import { paymentDialog } from "./payments.js";

export function invoiceTable({ orgScoped, staff }) {
  const table = dataTable({
    columns: [
      {
        label: "Invoice",
        render: (invoice) => h("div", {},
          h("span", { class: "mono" }, invoice.number),
          h("small", { class: "muted block" }, invoice.description),
          invoice.linkedCharges ? h("small", { class: "muted block" }, `${invoice.linkedCharges} property charge(s)`) : null),
      },
      orgScoped ? null : { label: "Organization", key: "organizationName" },
      { label: "Amount", render: (invoice) => money(invoice.amount, invoice.currency) },
      { label: "Balance", render: (invoice) => (invoice.status === "issued" ? money(invoice.balance, invoice.currency) : "—") },
      { label: "Due", render: (invoice) => fmtDate(invoice.dueDate) },
      {
        label: "Status",
        render: (invoice) => [invoice.overdue ? badge("past_due", "Overdue") : badge(invoice.status), invoice.pendingPayments ? h("small", { class: "muted block" }, `${invoice.pendingPayments} payment(s) being verified`) : null],
      },
      {
        label: "",
        render: (invoice) => h("div", { class: "row-actions" },
          button("PDF", () => download(`/api/invoices/${invoice.id}/pdf`), { kind: "small ghost", iconName: "download" }),
          !staff && invoice.status === "issued" ? button("I have paid", () => paymentDialog(invoice, () => table.refresh()), { kind: "small primary" }) : null,
          staff && invoice.status === "issued" && !invoice.paidAmount ? button("Void", () => formDialog(`Void ${invoice.number}`, [
            { name: "reason", label: "Reason", required: true, max: 300 },
            { type: "note", label: "Voiding releases any linked property charges back to the charge register." },
          ], async (values, close) => {
            await api("POST", `/api/invoices/${invoice.id}/void`, values);
            close();
            toast("Invoice voided.");
            table.refresh();
          }, { submitLabel: "Void invoice" }), { kind: "small ghost danger-text" }) : null),
      },
    ].filter(Boolean),
    filters: [{ name: "status", label: "Status", value: "", options: [["", "All invoices"], ["issued", "Unpaid"], ["overdue", "Overdue"], ["paid", "Paid"], ["void", "Void"]] }],
    searchPlaceholder: null,
    load: (query) => api("GET", `/api/invoices?${query}`),
    emptyText: "No invoices.",
  });
  return table;
}

export async function issueInvoiceDialog(onDone) {
  const [organizations, plans] = await Promise.all([orgOptions(), api("GET", "/api/plans")]);
  formDialog("Issue invoice", [
    { name: "organizationId", label: "Organization", type: "select", required: true, options: organizations },
    { name: "planId", label: "Plan", type: "select", options: [["", "Organization's current plan"], ...plans.items.map((plan) => [String(plan.id), `${plan.name} · ${money(plan.price, plan.currency)}`])] },
    { name: "amount", label: "Amount (UGX)", type: "number", min: 1, help: "Leave empty to use the plan price." },
    { name: "description", label: "Description", max: 300, help: "Leave empty for the plan and period." },
    { name: "periodStart", label: "Service period start", type: "date", help: "Defaults to the renewal date or today." },
    { name: "dueDate", label: "Due date", type: "date" },
  ], async (values, close) => {
    const body = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== "" && value !== null));
    body.organizationId = Number(body.organizationId);
    if (body.planId) body.planId = Number(body.planId);
    const result = await api("POST", "/api/invoices", body);
    close();
    toast(`${result.invoice.number} issued.`);
    onDone?.();
  }, { wide: true, submitLabel: "Issue invoice" });
}

export function invoicesSection({ orgScoped, staff }) {
  const table = invoiceTable({ orgScoped, staff });
  return {
    el: table.el,
    actions: staff ? [button("Issue invoice", () => issueInvoiceDialog(() => table.refresh()), { kind: "primary", iconName: "plus" })] : [],
    refresh: () => table.refresh(),
  };
}
