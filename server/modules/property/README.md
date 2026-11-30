# Property & Facilities server modules

All Property & Facilities APIs live in this folder. `index.js` collects the routes and is imported once by `server/app.js`; do not add property routes directly to `app.js`.

## Files

- `common.js` — shared enums, organization-scope helpers (`orgFilter`, `assertOrgScope`, `parentOrg`, `sameOrgId`), audit wrapper, patch and date helpers. Start here when adding a new section.
- `portfolio.js` — property → building → floor → unit → room hierarchy, facility assets, nested location tree and `/api/properties*` endpoints.
- `community.js` — residents, occupants and property/community managers; also reports work-order counts from existing Maintenance records.
- `tenancy.js` — leases, co-tenants and auditable occupancy events.
- `vendors.js` — vendor register, contact/insurance/licence data, contracts and expiry summaries.
- `inspections.js` — preventive plans, generated inspections, checklist items, findings and corrective action.
- `gate.js` — visitor passes, gate movement log, watchlist, patrol checkpoints and patrol scans.
- `amenities.js` — amenity register and conflict-checked bookings.
- `documents.js` — document register with expiry and access-role metadata.
- `utilities.js` — meters, readings, charges and audited charge generation across active tenancies.
- `communications.js` — staff announcements and the resident-safe dashboard.
- `jobs.js` — hourly reminders for expiring records and upcoming work; called from `server/jobs.js`.
- `index.js` — route registry and `propertyReminders` re-export.

## Rules for new code

1. Scope every read and write by `organization_id`. Use `orgFilter` for lists and `assertOrgScope` / `sameOrgId` for records reached by ID.
2. Keep staff-only writes behind `requirePropertyStaff`; resident reads must go through explicit resident endpoints and must not expose internal IDs.
3. Use `auditWrite` for changes so tenant activity remains traceable.
4. Add tables in `server/migrations/property-operations.js` (or a new later migration), never by editing an old migration.
5. Add coverage in `test/properties.test.js` and `test/property-operations.test.js`.
