# Deployment

OSVIA Business Care is one Node.js process with a SQLite database in `DATA_DIR`. It does not need a separate database server.

## Requirements

- Node.js 22.13 or newer. Node 24 is what the tests were run on.
- About 200 MB of RAM for the portal process.
- A folder for `DATA_DIR` that is backed up (see `BACKUP.md`).

## Run directly (what this PC uses today)

```bat
npm ci --omit=dev
copy .env.example .env
npm start
```

Open the address in `APP_URL` (default http://127.0.0.1:3080). The first visit asks for the administrator account. There is no default password. Set `SETUP_TOKEN` in `.env` before the first start if anyone else can reach the address, and remove it afterwards.

The administrator and every technician must turn on two-factor authentication before they can use staff tools (`REQUIRE_STAFF_MFA=true`).

## Going public

Put the portal behind a reverse proxy that terminates HTTPS. Then set:

```ini
NODE_ENV=production
APP_URL=https://care.osviatech.com
COOKIE_SECURE=true
TRUST_PROXY=true
BACKUP_KEY=<long random value kept in a password manager>
```

With `NODE_ENV=production` the portal refuses to start if `COOKIE_SECURE` is not `true`, `APP_URL` is not `https://`, or staff two-factor is turned off.

Only set `TRUST_PROXY=true` when the proxy is the only thing that can reach the portal port. Otherwise clients can fake their IP address in rate limits and the audit log.

Keep `HOST=127.0.0.1` when the proxy runs on the same machine. Do not change the existing reverse proxy for other OSVIA services (Ontike, Uptime Kuma). Add a new site block for this host name only.

## Docker Compose

The files are deployed on the OSVIA server. Use both compose files so the portal and MeshCentral can be reached by the shared reverse proxy through the external `webnet` network:

```bash
cp .env.example .env        # edit it; NODE_ENV=production needs the HTTPS settings above
docker compose -f compose.yaml -f compose.webnet.yaml --profile meshcentral up -d --build
docker compose -f compose.yaml -f compose.webnet.yaml --profile meshcentral ps   # wait for "healthy"
```

- The portal port is published on `127.0.0.1:3080` only.
- The container runs as the unprivileged `node` user with a read-only root filesystem, all capabilities dropped, a 512 MB memory limit and a health check on `/api/health`.
- Portal data lives in the `portal-data` volume. Nothing mounts the Docker socket.
- MeshCentral is enabled by the `meshcentral` profile. Its image is pinned by digest. It is **not published on the host**; the reverse proxy reaches it as `meshcentral:8080` over `webnet`.
- MeshCentral uses TLS offload: Cloudflare terminates public TLS, Nginx proxies HTTP/WebSocket internally, and MeshCentral is configured with `certUrl=https://mesh.osviatech.com:443`. `MESHCENTRAL_ALIASPORT=443` keeps generated agent installers pointed at the public WebSocket port.
- The portal sets `NODE_OPTIONS=--dns-result-order=ipv4first` before launching `meshctrl`, so control connections do not hang on unreachable IPv6 DNS results.
- MeshCentral data, files, backups and web assets live in named volumes (`mesh-data`, `mesh-files`, `mesh-backups`, `mesh-web`). Back up these volumes as a set.
- The portal receives a read-only bind mount of the MeshCentral login key at `/etc/osvia/mesh-login.key`. Keep the host file outside the Git repository, mode `600`, owned by the container's `node` user.
- Do not run `docker compose down` on this shared host. Use `stop`, `up -d` and `ps` scoped to this project.

Nginx and Cloudflare ingress for `mesh.osviatech.com` live in the shared infrastructure, not in this repository. Keep the MeshCentral port unpublished so the hostname is the only ingress.

## Boot and self-healing

Docker is enabled at boot and both containers use `restart: unless-stopped`, so a normal power loss or server restart brings them back automatically. An additional project-specific watchdog covers manual stops, a wedged health check, and a missing `webnet` network:

- Script: `/srv/web/scripts/ensure-businesscare.sh`
- Log: `/srv/web/logs/ensure-businesscare.log`
- Cron: `@reboot sleep 60` and every 5 minutes
- It runs Compose with **both** compose files and `--profile meshcentral`, then starts or throttles-restarts only the portal and MeshCentral containers. It never deletes volumes or changes users, devices, groups, database rows, or auth settings.
- It also checks the proxy routes for `businesscare.osviatech.com/api/health` and `mesh.osviatech.com/`.

The two proxy configs resolve upstream names at request time (`resolver 127.0.0.11`), so Nginx no longer fails to load if the portal or MeshCentral container is still starting after a cold boot.

To check recovery manually:

```bash
/srv/web/scripts/ensure-businesscare.sh
tail -n 10 /srv/web/logs/ensure-businesscare.log
```

Do not use `docker compose down`, remove named volumes, or disable staff two-factor authentication to work around a startup problem.

## Upgrading

1. `npm run backup` (or let the nightly backup run).
2. Stop the portal, update the files, `npm ci --omit=dev`.
3. Optional dry run on a copy: `npm run migrate:check -- data/osvia.sqlite`.
4. Start the portal. Pending migrations run automatically; a `premigration-v<N>-*.sqlite` copy is written to `data/backups` first.

## Load test

`npm run loadtest` starts a separate portal process on port 3099 with a throwaway database, seeds 300 tickets and 150 devices, and runs 25 concurrent workers for 20 seconds. Settings: `LOADTEST_SECONDS`, `LOADTEST_CONCURRENCY`, `LOADTEST_TICKETS`, `LOADTEST_DEVICES`, `LOADTEST_PORT`.
