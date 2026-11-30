# Security notes

## Controls in place

- Passwords hashed with scrypt. No default accounts; the first administrator is created on the setup page (optionally protected by `SETUP_TOKEN`).
- MFA is optional per account by default. Accounts that enable TOTP are challenged at sign-in; an administrator can separately require staff enrollment for ordinary staff tools. When enforcement is enabled, the Remote Desk fleet view and session endpoint remain exempt, while remote launches still require recorded consent, a healthy MeshCentral connection and a fresh online agent. OSVIA administrators and customer administrators can grant or revoke consent; technicians cannot grant it, and every consent change is audited.
- Database migration 8 clears all existing account MFA enrollments and outstanding MFA challenges, turns off the global staff MFA requirement, and records the reset in the audit log. Users can opt in again from Account. The server creates a pre-migration backup; that archive may still contain prior MFA secrets (encrypted if `BACKUP_KEY` is configured), so permanently purging historical copies requires separate backup cleanup.
- Session cookies are HttpOnly and SameSite=Lax, and also Secure when `COOKIE_SECURE=true`. Sessions expire after `SESSION_IDLE_MINUTES` of inactivity, and suspending an organization ends its sessions.
- Every state-changing request needs the per-session CSRF token and a same-origin `Origin`/`Referer`.
- Rate limits on sign-in, registration, invitation and password endpoints.
- Every permission is checked on the server. Customers only ever receive data for their own organization. Customer users only see their own tickets and assigned devices.
- Strict Content-Security-Policy (no inline scripts or styles), `X-Frame-Options`-equivalent `frame-ancestors 'none'`, and no third-party scripts.
- Uploads limited to 5 MB and to PNG, JPEG, PDF and plain text, detected from file contents. Downloads are served as attachments with a sandbox CSP.
- Payments stay *pending* until an administrator confirms the money arrived. Only then are invoices marked paid and subscriptions activated. The portal does not connect to any mobile-money API.
- MeshCentral credentials stay on the server (see `MESHCENTRAL.md`).
- Audit log of sign-ins, permission changes, billing actions, remote sessions and settings changes. An audit summary groups privileged activity for staff and hides internal event names from customer administrators.
- Server metrics are staff-only and clearly labelled as OSVIA portal-server measurements; no synthetic endpoint telemetry is shown.
- OpenAI key configuration is administrator-only in **Settings → AI provider**. The key is AES-256-GCM encrypted at rest with the application secret, never returned to the browser, and excluded from audit details. Optional environment variables remain as a legacy fallback. Keep `DATA_DIR/app-secret.key` (or `APP_SECRET`) protected and recoverable; losing/changing it makes the saved integration key unreadable.
- AI Operations is staff-only and sends a minimized, pseudonymized snapshot plus the staff question to OpenAI using the Responses API with `store: false`. Names, addresses, serial numbers, user names, notes, and incident titles are excluded from the snapshot. The portal audits model/request counts, not the question or response, and does not expose remote command tools.

## Known risks and limits

- **Hosting from an office or home connection:** a residential line usually has a changing IP address, no uptime guarantee, and an ISP that may block inbound ports. Opening ports on the router exposes this PC to the internet. Prefer a VPS or a tunnel (for example Cloudflare Tunnel) with HTTPS, and keep this PC patched and its disk encrypted.
- SQLite runs in one process. That is fine for the expected load (see the load test in `DEPLOYMENT.md`) but is not highly available.
- If `BACKUP_KEY` is empty, backups are not encrypted.
- With `MESHCENTRAL_PASSWORD_FILE`, the MeshCentral password is visible in the process list while `meshctrl` runs. Use a login key file.
- Email delivery depends on your SMTP provider. Failed emails are retried and shown under **Settings → System**.
- **External AI provider:** `store: false` is an API request setting, not a promise that the provider never processes or retains request data under every account configuration. Review the current OpenAI API data controls, contract, and retention terms; do not include credentials or personal/sensitive information in the staff question. AI output is advisory and must be verified against OSVIA's timestamped evidence.
- **OpenAI connection test:** the dashboard test submits a minimal prompt without device/customer data and may incur a small API usage charge. Actual AI Operations analysis sends its disclosed minimized snapshot plus the staff question.
- **Monitoring evidence:** website/server probes report reachability, response and available certificate data; they do not provide endpoint CPU, disk, or throughput telemetry. Stale/unknown status is not proof a machine is powered off. Remote changes are not executed by AI.

## Reporting a problem

Email the OSVIA administrator listed in `CONTACT_EMAIL`. Do not post vulnerability details in public chats.
 - Database migration 8 clears all existing account MFA enrollments and outstanding MFA challenges, turns off the global staff MFA requirement, and records the reset in the audit log. Users can opt in again from Account. The server creates a pre-migration backup; that archive may still contain prior MFA secrets (encrypted if `BACKUP_KEY` is configured), so permanently purging historical copies requires separate backup cleanup.
