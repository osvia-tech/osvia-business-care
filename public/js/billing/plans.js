import {
  api, badge, button, card, clear, fmtDate, formDialog, h, isRole,
  money, toast,
} from "../core.js";

export function plansGrid(plans, { onRequest, onEdit, currentPlanId }) {
  return h("div", { class: "plans" }, plans.map((plan) => h("article", { class: `plan ${plan.id === currentPlanId ? "current" : ""} ${plan.active ? "" : "inactive"}` },
    h("h3", {}, plan.name, plan.id === currentPlanId ? h("span", { class: "chip" }, "Current") : null, !plan.active ? h("span", { class: "chip" }, "Hidden") : null),
    h("p", { class: "price" }, money(plan.price, plan.currency), h("small", {}, plan.billingPeriodMonths === 1 ? " / month" : ` / ${plan.billingPeriodMonths} months`)),
    h("p", { class: "muted small" }, plan.description),
    h("ul", {},
      h("li", {}, `Up to ${plan.deviceLimit} devices`),
      h("li", {}, `${plan.supportHours} support hours`),
      h("li", {}, `${plan.monitorLimit} monitors`),
      h("li", {}, `Response target ${plan.responseTargetHours} h`),
      plan.onsiteVisits ? h("li", {}, `${plan.onsiteVisits} on-site visit(s)`) : null,
      plan.remoteSupport ? h("li", {}, "Remote support") : null),
    onRequest && plan.id !== currentPlanId ? button("Request this plan", () => onRequest(plan), { kind: "ghost block" }) : null,
    onEdit ? button("Edit", () => onEdit(plan), { kind: "ghost block" }) : null)));
}

function planDialog(plan, onDone) {
  formDialog(plan ? `Edit ${plan.name}` : "New plan", [
    { name: "name", label: "Name", required: true, max: 80, value: plan?.name },
    { name: "price", label: "Price (UGX)", type: "number", required: true, min: 1, value: plan?.price },
    { name: "billingPeriodMonths", label: "Billing period (months)", type: "number", min: 1, maxValue: 24, value: plan?.billingPeriodMonths ?? 1 },
    { name: "deviceLimit", label: "Devices covered", type: "number", required: true, min: 1, value: plan?.deviceLimit },
    { name: "monitorLimit", label: "Monitors included", type: "number", min: 0, value: plan?.monitorLimit ?? 2 },
    { name: "supportHours", label: "Support hours per month", type: "number", required: true, min: 0, value: plan?.supportHours },
    { name: "responseTargetHours", label: "Advertised response target (hours)", type: "number", required: true, min: 1, value: plan?.responseTargetHours },
    { name: "onsiteVisits", label: "On-site visits per period", type: "number", min: 0, value: plan?.onsiteVisits ?? 0 },
    { name: "description", label: "Description", type: "textarea", rows: 2, required: true, max: 1000, value: plan?.description, full: true },
    { name: "remoteSupport", label: "Includes remote support", type: "checkbox", value: plan ? plan.remoteSupport : true },
    { name: "active", label: "Offered to customers", type: "checkbox", value: plan ? plan.active : true },
  ], async (values, close) => {
    if (plan) await api("PATCH", `/api/plans/${plan.id}`, values);
    else await api("POST", "/api/plans", values);
    close();
    toast("Plan saved. SLA targets are managed under Settings.");
    onDone?.();
  }, { wide: true });
}

export async function plansSection({ staff, summary }) {
  const data = await api("GET", "/api/plans");
  const content = h("div");
  const render = () => {
    clear(content, plansGrid(data.items, {
      currentPlanId: summary?.planId,
      onEdit: staff ? (plan) => planDialog(plan, async () => {
        const updated = await api("GET", "/api/plans");
        data.items = updated.items;
        render();
      }) : null,
      onRequest: staff ? null : (plan) => formDialog(`Request the ${plan.name} plan`, [
        { type: "note", label: "OSVIA will confirm the change and issue an invoice." },
        { name: "note", label: "Message (optional)", max: 300 },
      ], async (values, close) => {
        const result = await api("POST", "/api/billing/request-plan", { planId: plan.id, note: values.note });
        close();
        toast(result.message);
      }, { submitLabel: "Send request" }),
    }));
  };
  render();
  return {
    el: content,
    actions: staff ? [button("New plan", () => planDialog(null, async () => {
      const updated = await api("GET", "/api/plans");
      data.items = updated.items;
      render();
    }), { kind: "primary", iconName: "plus" })] : [],
  };
}

export function subscriptionCard(org, reload) {
  return card("Subscription", [
    h("p", {}, `${org.planName || "No plan"} · `, badge(org.subscriptionStatus), org.renewalDate ? ` · renews ${fmtDate(org.renewalDate)}` : ""),
    isRole("admin") ? h("div", { class: "row" },
      button("Change plan", async () => {
        const plans = await api("GET", "/api/plans");
        formDialog("Change plan", [
          { name: "planId", label: "Plan", type: "select", options: [["", "No plan"], ...plans.items.map((plan) => [String(plan.id), `${plan.name} · ${money(plan.price)}`])], value: org.planId ? String(org.planId) : "" },
          { name: "note", label: "Note", max: 300 },
          { type: "note", label: "This does not activate the subscription. Issue an invoice; it activates when a payment is verified." },
        ], async (values, close) => {
          await api("POST", `/api/organizations/${org.id}/subscription`, { planId: values.planId ? Number(values.planId) : null, note: values.note });
          close();
          reload();
        });
      }, { kind: "ghost small" }),
      button("Set status", () => formDialog("Subscription status", [
        { name: "status", label: "Status", type: "select", options: [["unpaid", "Unpaid"], ["past_due", "Past due"], ["suspended", "Suspended"], ["cancelled", "Cancelled"]], value: org.subscriptionStatus },
        { name: "note", label: "Reason", max: 300 },
        { type: "note", label: "Active can only be reached by verifying a payment." },
      ], async (values, close) => {
        await api("POST", `/api/organizations/${org.id}/subscription`, values);
        close();
        reload();
      }), { kind: "ghost small" }),
      button("Issue invoice", () => issueInvoiceForOrg(org.id, reload), { kind: "ghost small" })) : null,
  ]);
}

async function issueInvoiceForOrg(organizationId, onDone) {
  const plans = await api("GET", "/api/plans");
  formDialog("Issue invoice", [
    { name: "planId", label: "Plan", type: "select", options: [["", "Organization's current plan"], ...plans.items.map((plan) => [String(plan.id), `${plan.name} · ${money(plan.price)}`])] },
    { name: "amount", label: "Amount (UGX)", type: "number", min: 1 },
    { name: "description", label: "Description", max: 300 },
  ], async (values, close) => {
    const body = { organizationId, ...Object.fromEntries(Object.entries(values).filter(([, value]) => value !== "" && value !== null)) };
    if (body.planId) body.planId = Number(body.planId);
    const result = await api("POST", "/api/invoices", body);
    close();
    toast(`${result.invoice.number} issued.`);
    onDone?.();
  }, { submitLabel: "Issue invoice" });
}
