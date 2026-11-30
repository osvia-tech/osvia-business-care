# Property & Facilities UI modules

This folder holds every Property & Facilities screen. `index.js` is the only module imported by `app.js`.

## Files

- `shared.js` — section constants, tab bar, `sectionHeader`, location-tree helpers (`fetchTree`, `treeOptions`, `residentOptions`, `leaseOptions`), filters and the reusable `resourceSection` table/form builder.
- `index.js` — dispatcher. Staff get the full section menu; residents/customers get only the Communication view, backed by server-side restrictions.
- `portfolio.js` — Portfolio & locations tab.
- `community.js` — Residents & managers tab.
- `assets.js` — Infrastructure assets and Facilities work orders tabs.
- `tenancy.js` — Tenancy & occupancy tab.
- `vendors.js` — Vendors & contracts tab.
- `inspections.js` — Inspections & compliance tab.
- `gate.js` — Gate & visitor tab.
- `amenities.js` — Amenities & bookings tab.
- `documents.js` — Documents tab.
- `utilities.js` — Utilities & charges tab.
- `communication.js` — Staff announcements tab and the resident dashboard fallback.

## Adding a section

1. Create one module in this folder and export a `somethingSection(main, query)` function.
2. Build tables/forms with `resourceSection` from `shared.js` so sorting, filtering, pagination, CSRF and error handling stay consistent.
3. Add the tab to `TABS` and register the function in `STAFF_SECTIONS` inside `index.js`.
4. Add the matching server routes in `server/modules/property/` and tests in `test/property-operations.test.js`.
5. Never expose raw internal IDs in resident-facing views.
