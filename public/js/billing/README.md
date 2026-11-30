# Billing UI modules

This folder holds every billing screen. `index.js` is the only module imported by `app.js`.

## Files

- `shared.js` — section tabs, header helper, payment-method labels and money formatting.
- `index.js` — dispatcher. Staff get verification, invoices, property charges and plans; customers get an overview, invoices, payments, charges and plan requests.
- `overview.js` — customer billing summary.
- `invoices.js` — invoice table, issue-invoice dialog and void workflow.
- `payments.js` — manual payment reporting, verification and receipts.
- `charges.js` — property-charge bills and the staff workflow to invoice selected charges.
- `plans.js` — plan catalogue, plan requests and the organization subscription card.

## Adding a section

1. Create one module in this folder and export a `...Section()` function returning `{ el, actions }`.
2. Use the existing table and dialog helpers so CSRF, sorting, filtering and pagination stay consistent.
3. Register the tab in `shared.js` and dispatch it from `index.js`.
4. Add matching server routes in `server/modules/billing/` and tests in `test/billing.test.js`.
5. Never expose raw internal IDs in customer-facing charge views, and never present payment as automatic. OSVIA verifies every payment manually.
