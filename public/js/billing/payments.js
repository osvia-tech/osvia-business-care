import {
  api, badge, button, dataTable, download, fmtDateTime, formDialog, h,
  label, money, orgOptions, PAYMENT_METHODS, toast,
} from "../core.js";
import { METHOD_LABELS } from "./shared.js";

export function paymentDialog(invoice, onDone, organizationId = null) {
  formDialog("Report a payment", [
    { type: "note", label: "Tell OSVIA about a payment you made. It stays pending until OSVIA confirms the money arrived; this form does not move any money." },
    { name: "amount", label: "Amount (UGX)", type: "number", required: true, min: 1, maxValue: invoice?.balance ?? undefined, value: invoice?.balance ?? "", help: invoice ? `The outstanding balance is ${money(invoice.balance, invoice.currency)}. Partial payments are accepted.` : null },
    { name: "method", label: "How you paid", type: "select", options: PAYMENT_METHODS.map((method) => [method, METHOD_LABELS[method] || label(method)]) },
    { name: "reference", label: "Payment reference", required: true, max: 120, help: "Use the reference shown by your bank, mobile-money provider, or payment receipt." },
    { name: "note", label: "Note", max: 500 },
  ], async (values, close) => {
    await api("POST", "/api/payments", { ...values, invoiceId: invoice?.id, organizationId });
    close();
    toast("Recorded as pending. OSVIA will verify it.");
    onDone?.();
  }, { submitLabel: "Submit for verification" });
}

function verifyDialog(payment, onDone) {
  formDialog("Verify payment", [
    { type: "note", label: `${money(payment.amount, payment.currency)} by ${METHOD_LABELS[payment.method] || label(payment.method)}, reference ${payment.reference}, from ${payment.organizationName}. Verify only after you match this amount and reference to OSVIA's payment records. Verified payments cannot be changed.` },
    { name: "confirmReceived", label: "I matched this payment to OSVIA's records", type: "checkbox" },
    { name: "reconciliationNote", label: "Where you matched it", required: true, max: 500, placeholder: "e.g. Bank statement 12 Oct, line 14" },
  ], async (values, close) => {
    if (!values.confirmReceived) throw new Error("Confirm that you matched this payment before verifying it.");
    await api("POST", `/api/payments/${payment.id}/verify`, values);
    close();
    toast("Payment verified.");
    onDone?.();
  }, { submitLabel: "Verify payment" });
}

export function paymentTable({ orgScoped, staff, onChange }) {
  const table = dataTable({
    columns: [
      { label: "Recorded", render: (payment) => fmtDateTime(payment.createdAt) },
      orgScoped ? null : { label: "Organization", key: "organizationName" },
      { label: "Amount", render: (payment) => money(payment.amount, payment.currency) },
      { label: "Method", render: (payment) => METHOD_LABELS[payment.method] || label(payment.method) },
      { label: "Reference", render: (payment) => h("span", { class: "mono" }, payment.reference) },
      { label: "Invoice", render: (payment) => payment.invoiceNumber || "—" },
      {
        label: "Status",
        render: (payment) => [badge(payment.status), payment.status === "pending" ? h("small", { class: "muted block" }, "Not yet confirmed by OSVIA") : null, payment.rejectedReason ? h("small", { class: "muted block" }, payment.rejectedReason) : null, payment.verifiedBy && payment.status === "verified" ? h("small", { class: "muted block" }, `by ${payment.verifiedBy}`) : null],
      },
      {
        label: "",
        render: (payment) => h("div", { class: "row-actions" },
          payment.status === "verified" ? button("Receipt", () => download(`/api/payments/${payment.id}/receipt`), { kind: "small ghost", iconName: "download" }) : null,
          staff && payment.status === "pending" ? button("Verify", () => verifyDialog(payment, () => { table.refresh(); onChange?.(); }), { kind: "small primary" }) : null,
          staff && payment.status === "pending" ? button("Reject", () => formDialog("Reject payment", [{ name: "reason", label: "Reason shown to the customer", required: true, max: 300, placeholder: "e.g. Reference not found on the statement" }], async (values, close) => {
            await api("POST", `/api/payments/${payment.id}/reject`, values);
            close();
            toast("Payment rejected.");
            table.refresh();
          }, { submitLabel: "Reject" }), { kind: "small ghost danger-text" }) : null),
      },
    ].filter(Boolean),
    filters: [{ name: "status", label: "Status", value: staff ? "pending" : "", options: [["", "All payments"], ["pending", "Awaiting verification"], ["verified", "Verified"], ["rejected", "Rejected"]] }],
    searchPlaceholder: null,
    load: (query) => api("GET", `/api/payments?${query}`),
    emptyText: staff ? "No payments match." : "No payments recorded.",
  });
  return table;
}

export function paymentsSection({ orgScoped, staff, onChange }) {
  const table = paymentTable({ orgScoped, staff, onChange });
  const report = async () => {
    if (!staff) return paymentDialog(null, () => table.refresh());
    const organizations = await orgOptions();
    formDialog("Record payment for", [{ name: "organizationId", label: "Organization", type: "select", required: true, options: organizations }], async (values, close) => {
      close();
      paymentDialog(null, () => { table.refresh(); onChange?.(); }, Number(values.organizationId));
    }, { submitLabel: "Continue" });
  };
  return {
    el: table.el,
    actions: [button("Report a payment", report, { kind: staff ? "ghost" : "primary", iconName: staff ? null : "plus" })],
    refresh: () => table.refresh(),
  };
}
