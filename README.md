# OSVIA Business Care

Managed IT support portal for OSVIA TECHNOLOGIES, Kampala ([osviatech.com](https://osviatech.com)): helpdesk with SLA, device and asset register, preventive maintenance, service monitoring and incidents, billing in UGX with manual payment verification, reports, and optional MeshCentral remote support with customer consent.

## Technologies

- Node.js 22.13+ (tested on Node 24) with the built-in `node:sqlite` database, no build step
- Plain ES modules in the browser, strict Content-Security-Policy, light and dark themes
- `nodemailer` for SMTP email and `meshcentral` for the official `meshctrl.js` bridge (the only runtime dependencies)
- Optional: MeshCentral through its official `meshctrl.js` tool, Docker Compose
- Optional: OpenAI Responses API for staff-only, read-only AI Operations triage

## Quick start (Windows)

```bat
npm ci --omit=dev
copy .env.example .env
npm start
```

Or double-click `start.cmd`. Open http://127.0.0.1:3080. The first visit creates the administrator (no default password). Two-factor authentication is optional per account by default; staff enforcement can be enabled from Settings.

## Roles

| Role | Can do |
| --- | --- |
| Administrator (OSVIA) | Everything: organizations, staff, plans, invoices, payment verification, settings, backups |
| Technician (OSVIA) | Tickets assigned to them or unassigned, devices, maintenance, monitoring, incidents, remote support |
| Customer administrator | Their organization's tickets, devices, users, billing, reports and remote-support consent |
| Customer user | Their own tickets and devices assigned to them |

OSVIA administrators can also record or revoke remote-support consent from a device page; every consent change is audited.

Every rule is enforced by the server, not just hidden in the page.

## AI Operations and Monitoring

The staff-only **AI Operations** page can summarize the portal's current device-reachability records, monitor status, open incidents, and monitoring integrations, then ask OpenAI for advisory next-step recommendations. Configure the key and model in the administrator dashboard under **Settings → AI provider**; changes take effect without a restart. The key is encrypted in the portal database using the application secret and is never returned to the browser. Protect and back up `DATA_DIR/app-secret.key` (or the configured `APP_SECRET`) because losing/changing it makes the saved key unreadable. `OPENAI_API_KEY` and `OPENAI_MODEL` remain optional server-environment fallbacks for legacy deployments. Do not put the key in source control or chat. OpenAI usage is subject to the configured provider project, its billing/quota, and its data-handling terms.

When staff request an analysis, the portal sends the staff question and a minimized, pseudonymized status snapshot to the OpenAI Responses API (`store: false`). The snapshot excludes organization/device names, hostnames, IP addresses, serials, assigned-user names, free-form incident titles, and notes. The portal does not save the question or returned analysis as chat history; an audit event records the model and request counts but not the question text. The assistant has no remote-command or repair tool. Staff-triggered status checks and MeshCentral syncs remain explicit actions and are audited separately. The **Settings → AI provider** connection test sends only a minimal test prompt (no OSVIA device data) and may incur a small OpenAI usage charge; use **AI Operations** to test an actual advisory request against the current minimized status snapshot.

Monitoring results are server-side HTTP/TCP/ping probes and optional MeshCentral agent status, not full endpoint CPU, memory, disk, or network-throughput telemetry. A fresh offline result is different from stale or unknown status. The Monitoring page's 24-hour check-success percentage is based on recorded check counts, not a time-weighted availability SLA. Review [Security](docs/SECURITY.md) and the provider's current data-handling and retention terms before sending operational data to an external AI service.

## Commands

| Command | Purpose |
| --- | --- |
| `npm start` | Run the portal |
| `npm test` | Automated tests (in-memory database, fake SMTP and fake meshctrl) |
| `npm run backup` | Write a backup to `data/backups` |
| `npm run restore -- <file>` | Restore a backup (stop the portal first) |
| `npm run migrate:check -- <db file>` | Migrate a copy of a database and compare row counts |
| `npm run loadtest` | Measure throughput against a throwaway portal on port 3099 |

## Documentation

- [Deployment and Docker](docs/DEPLOYMENT.md)
- [MeshCentral](docs/MESHCENTRAL.md)
- [Backup and restore](docs/BACKUP.md)
- [Security](docs/SECURITY.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Upgrade report](docs/UPGRADE-REPORT.md)

## Not included

- No mobile-money or card API. Payments are recorded as pending and an administrator verifies them against the OSVIA statement.
- A MeshCentral agent must be installed by an authorized technician on each customer device; registering a device here does not install an agent.

Never commit `.env`, `.env.*` (except `.env.example`), or `data/`.
