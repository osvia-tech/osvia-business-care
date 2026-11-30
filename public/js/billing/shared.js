import { h, money, pageHeader } from "../core.js";

export const STAFF_TABS = [
  ["payments", "Payments to verify"],
  ["invoices", "Invoices"],
  ["charges", "Property charges"],
  ["plans", "Plans"],
];

export const CUSTOMER_TABS = [
  ["overview", "Overview"],
  ["invoices", "Invoices"],
  ["payments", "Payments"],
  ["charges", "Property charges"],
  ["plans", "Service plans"],
];

export const METHOD_LABELS = {
  mobile_money_manual: "Mobile money",
  bank_transfer: "Bank transfer",
  cash: "Cash",
  cheque: "Cheque",
  other: "Other",
};

export function tabs(active, items) {
  return h("nav", { class: "tabs", "aria-label": "Billing sections" }, items.map(([key, text]) => h("a", {
    href: `#/billing?tab=${key}`,
    class: active === key ? "active" : "",
  }, text)));
}

export function sectionHeader(title, description, active, actions = [], items = STAFF_TABS) {
  return [pageHeader(title, description, actions), tabs(active, items)];
}

export function moneyText(amount, currency = "UGX") {
  return amount === null || amount === undefined ? "—" : money(amount, currency);
}
