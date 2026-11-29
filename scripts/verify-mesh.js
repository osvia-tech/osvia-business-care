import path from "node:path";
import { loadEnv, projectRoot } from "../server/env.js";
import { openDatabase } from "../server/db.js";
import { checkHealth, meshConfig, meshConfigured, remoteLaunchUrl, syncDevices } from "../server/meshcentral.js";

loadEnv(path.join(projectRoot, ".env"));
const dataDir = path.resolve(projectRoot, process.env.DATA_DIR || "data");
const db = openDatabase(path.join(dataDir, "osvia.sqlite"));
try {
  const config = meshConfig();
  const configured = meshConfigured(config);
  const health = await checkHealth(db);
  const sync = configured ? await syncDevices(db) : { status: "not_configured", updated: 0, created: 0, located: 0 };
  const requestedId = Number(process.argv[2]);
  const device = Number.isInteger(requestedId) && requestedId > 0
    ? db.prepare("SELECT * FROM devices WHERE id = ?").get(requestedId)
    : db.prepare("SELECT * FROM devices WHERE mesh_node_id IS NOT NULL AND mesh_node_id <> '' ORDER BY id LIMIT 1").get();
  const desk = db.prepare("SELECT status, detail, checked_at FROM integration_health WHERE name = 'meshcentral'").get();
  const urls = device
    ? Object.fromEntries(["desktop", "terminal", "files", "general"].map((mode) => [mode, remoteLaunchUrl(device, mode)]))
    : null;
  console.log(JSON.stringify({
    env: {
      configured,
      publicUrlSet: Boolean(config.publicUrl),
      controlUrlSet: Boolean(config.controlUrl),
      userSet: Boolean(config.user),
      meshctrlPathSet: Boolean(config.meshctrl),
      loginKeyFileSet: Boolean(config.keyFile),
      passwordFileSet: Boolean(config.passwordFile),
      tlsInsecure: process.env.MESHCTRL_TLS_INSECURE === "true",
    },
    health,
    sync,
    desk,
    device: device ? {
      id: device.id,
      name: device.name,
      meshNodeId: device.mesh_node_id,
      reachability: device.reachability,
      consentAt: device.consent_at,
      meshConn: device.mesh_conn,
      os: device.operating_system,
      lastSeenIp: device.last_seen_ip,
    } : null,
    urls,
  }, null, 2));
} finally {
  db.close();
}
