# Billing server modules

All billing APIs live in this folder. `index.js` collects the routes and is imported once by `server/app.js`; do not add billing routes directly to `app.js`.

## Files

- `common.js` — access rules, shared selects, plan fields, invoice numbering and subscription event helper. Start here when adding a new billing section.
- `plans.js` — service plan catalogue and plan tiers.
- `subscriptions.js` — plan requests, manual plan/status changes and subscription history.
- `summary.js` — customer and staff billing totals, including property-charge arrears.
- `charges.js` — read-only, ID-free property-charge bills for customer billing pages.
- `invoices.js` — invoice list, issue invoice, issue invoice from property charges, void, PDF and linked-charge handling.
- `payments.js` — manual payment recording, verification, rejection and receipts. A verified payment is the only way to mark an invoice paid and activate a subscription.
- `jobs.js` — renewal, invoice and property-charge reminder jobs; called hourly from `server/jobs.js`.
- `index.js` — route registry and `billingJobs` re-export.

## Rules for new code

1. Every read and write must be scoped by `organization_id`. Use `billingScope` for lists and explicit organization checks for records reached by ID.
2. Customer roles may read billing data for their own organization only. Customer-visible charge responses must not include internal IDs.
3. Payments stay pending until an administrator verifies the money against the OSVIA statement. Never add a provider API, token or automatic settlement without a separate legal and security review.
4. Keep audit records for plan, invoice, payment and subscription changes.
5. Add tables or columns in `server/migrations/billing-links.js` (or a new later migration), never by editing an old migration.
6. Add coverage in `test/billing.test.js` and keep `npm test` green.
