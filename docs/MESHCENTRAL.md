# MeshCentral integration

## Status

MeshCentral is an optional but production-supported part of OSVIA Business Care. The portal runs the official `meshctrl.js` command-line tool; it does not call MeshCentral internal HTTP APIs and never sends MeshCentral credentials to the browser. The public hostname is `https://mesh.osviatech.com`.

The older `meshcentral/` folder is a local-development example only (`https://127.0.0.1:4430`). Production uses the Docker Compose service in `compose.yaml`.

## What the portal does

| Purpose | Command |
| --- | --- |
| Health check | `meshctrl serverinfo --json` |
| Device sync | `meshctrl listdevices --id <device group id> --json` |

Device sync updates name, operating system and the agent connection state (`conn`) for devices in each organization's mapped device group. It also records an allowlisted, read-only inventory snapshot (reported hostname, agent build, OS description, power state, machine type, domain, group, first connect, last boot, default route IP and tags). Credentials, recovery keys, sessions, links and arbitrary MeshCentral blobs are never imported. Inventory is evidence of what MeshCentral reported, not live CPU, memory, disk or network-throughput telemetry. A device is shown as online only when MeshCentral reports an agent connection. Devices already mapped to another organization are never moved.

For remote support the portal builds `MESHCENTRAL_URL/?gotonode=<node id>&viewmode=<10-13>`. The technician signs in to MeshCentral with their own account; the portal only records the launch, audit event and notification.

## Remote support rules

A technician or administrator can open a remote session only when all of these are true:

- the organization is active;
- the device is linked to a MeshCentral node;
- an OSVIA administrator or the customer administrator has recorded consent for that device;
- MeshCentral is configured and its latest health check is successful;
- the device has a recent MeshCentral sync and its agent is online;
- the technician enters a reason.

Each launch is stored in the device's remote-session history, the audit log and a customer-administrator notification. The portal does not hide the MeshCentral agent or bypass the customer's security tools. Remote Desk is intentionally exempt from the portal-wide staff MFA enrollment gate; the per-session checks above still apply.

## Production deployment

Use the pinned Compose service and the reverse-proxy override:

```bash
docker compose -f compose.yaml -f compose.webnet.yaml --profile meshcentral up -d --build
```

MeshCentral listens internally on port `8080` with TLS offload. Cloudflare terminates public TLS and the shared Nginx proxy forwards HTTPS/WebSocket traffic to `meshcentral:8080` on the external `webnet` network. The container has no published host port. `MESHCENTRAL_ALIASPORT=443` must stay set so generated agent settings use the public `wss://mesh.osviatech.com:443/agent.ashx` URL; without it agents are told to connect to `wss://...:8080` and never register.

The portal container sets `NODE_OPTIONS=--dns-result-order=ipv4first`. This avoids `meshctrl` timeouts when `mesh.osviatech.com` resolves to an IPv6 address that is not reachable from the Docker network.

Persistent volumes: `mesh-data`, `mesh-files`, `mesh-backups`, `mesh-web`. Back them up together.

### First-start setup

1. Confirm the MeshCentral container is healthy and `https://mesh.osviatech.com/` shows the MeshCentral login page.
2. In MeshCentral, create a site administrator account if one was not created automatically, and enable MFA for it.
3. Create a dedicated service account named `portal-sync` with no server-wide rights. Grant it read access only to the customer device groups that OSVIA will sync.
4. Generate the MeshCentral login-token key from the server and store it outside Git as the login-key file mounted into the portal at `/etc/osvia/mesh-login.key` (mode `600`):

   ```bash
   docker exec osvia-business-care-meshcentral-1 \
     node /opt/meshcentral/meshcentral/meshcentral \
     --configfile /opt/meshcentral/meshcentral-data/config.json \
     --logintokenkey > /srv/web/secrets/osvia-business-care/mesh-login.key
   chmod 600 /srv/web/secrets/osvia-business-care/mesh-login.key
   chown 1000:1000 /srv/web/secrets/osvia-business-care/mesh-login.key
   ```

   Treat this file as a credential. Never commit or print it.

5. Set these portal values in `.env`:

   ```ini
   MESHCENTRAL_URL=https://mesh.osviatech.com
   MESHCENTRAL_CONTROL_URL=wss://mesh.osviatech.com:443
   MESHCTRL_PATH=/app/node_modules/meshcentral/meshctrl.js
   MESHCTRL_TLS_INSECURE=false
   MESHCENTRAL_USER=portal-sync
   MESHCENTRAL_LOGINKEY_FILE=/etc/osvia/mesh-login.key
   MESH_SYNC_MINUTES=5
   ```

6. Recreate the portal so it loads the new environment and read-only key mount:

   ```bash
   docker compose -f compose.yaml -f compose.webnet.yaml --profile meshcentral up -d --force-recreate --no-deps portal
   ```

7. In **Settings → System**, choose **Check MeshCentral**. It must show *Healthy* and the `integration_health.meshcentral` row must be `ok`.
8. In MeshCentral, copy each customer device group ID (they start with `mesh//`). In the portal, edit the organization and paste it into **MeshCentral group**.
9. Choose **Sync MeshCentral** on the Devices page, or wait for the next scheduled sync, and confirm the devices appear with the correct online state.
10. Install the official group-specific MeshCentral agent on the customer device with the customer's authorization and local administrator access. A registered OSVIA device does not install or enroll an agent.

`MESHCTRL_TLS_INSECURE` must remain `false` in production. It exists only for a local self-signed certificate.

## Verification

```bash
curl --http1.1 -sS -o /dev/null -w '%{http_code}\n' https://mesh.osviatech.com/   # expect 200
curl --http1.1 -sS -i --max-time 10 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Sec-WebSocket-Version: 13' \
  https://mesh.osviatech.com/agent.ashx | head -1                               # expect HTTP/1.1 101
curl -sS --get --data-urlencode "id=$MESH_ID" --data-urlencode 'installflags=2' \
  https://mesh.osviatech.com/meshsettings | grep MeshServer                     # expect :443
docker ps --filter name=meshcentral                                             # expect healthy
npm test                                                                        # fake meshctrl tests
docker exec osvia-business-care-portal-1 node scripts/verify-mesh.js [deviceId]  # health, sync and URLs
```

To test a real Linux x86-64 agent, download the group-bound installer (not the static `id=6` binary):

```bash
curl -sS --fail --get \
  --data-urlencode "id=$MESH_ID" \
  --data-urlencode 'meshinstall=6' \
  --data-urlencode 'installflags=2' \
  -o meshagent https://mesh.osviatech.com/meshagents
chmod +x meshagent
sudo ./meshagent -install
```

`installflags=2` is install-only; run `-install` explicitly. Confirm with `meshctrl ListDevices` that the node has `conn > 0`. A real remote session, a real enrolled agent and a fresh successful sync are the only proof that remote device management works.
