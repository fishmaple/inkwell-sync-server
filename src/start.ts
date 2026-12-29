import { setDefaultResultOrder } from "node:dns";
import { setDefaultAutoSelectFamily } from "node:net";
import { serve } from "@hono/node-server";
import { loadOrCreateAdminKey } from "./admin-key";
import { createApp, type AppMount } from "./app";
import { loadConfig } from "./config";
import { openDatabase } from "./db";
import { sweepBlobCleanup, sweepExpiredUploads, sweepTrash } from "./maintenance";
import { startJobs } from "./jobs";
import { enableMetrics } from "./metrics";
import { onlineMigration, prepareLayout } from "./migrate";
import { createBlobStore, prepareStorage } from "./storage";
import { PERF_LOG_MS } from "./perf";

// Some self-hosted hosts have no working IPv6. Racing IPv6 against IPv4 makes
// outbound R2/OIDC calls time out, so prefer IPv4 and skip happy eyeballs.
setDefaultResultOrder("ipv4first");
setDefaultAutoSelectFamily(false);

export async function startServer(options: { mount?: AppMount } = {}): Promise<void> {
  const config = await prepareStorage(loadConfig());
  const admin = loadOrCreateAdminKey(config.dataDir, config.adminKey);
  config.adminKey = admin.key;
  const db = await openDatabase(config);
  await prepareLayout(config, db);
  enableMetrics();
  const blobs = createBlobStore(config, db);
  const app = createApp({ config, db }, options.mount);

  if (admin.created) console.log("Admin key written to the data directory");
  console.log("Admin page: /admin (admin.key or ADMIN_KEY)");
  console.log(`Perf logs: operations slower than ${PERF_LOG_MS}ms`);
  if (config.mode === "single") {
    const account = await db.ensureSingleAccount();
    console.log(`Single-account mode. Issued account ID: ${account.id}`);
  } else {
    console.log("Central mode. Users receive an account ID after login.");
  }
  const inline = config.storage.kind === "r2" ? `, inline under ${config.storage.inlineMaxBytes} bytes` : "";
  console.log(`Database: ${config.database.kind}, storage: ${config.storage.kind}${inline}, ${config.requireEncryption ? "encryption required" : "plaintext allowed"}`);

  const server = serve({ fetch: app.fetch, port: config.port, hostname: "0.0.0.0" }, (info) => {
    const shown = info.address === "0.0.0.0" ? "127.0.0.1" : info.address;
    console.log(`Sync server listening at http://${shown}:${info.port}`);
    if (config.oidc) console.log("SSO is enabled");
    if (config.allowDevLogin) console.log("Developer login is enabled");
  });

  const migration = onlineMigration(config, db);
  const drain = startJobs(db.jobs, [
    { id: "uploads", delay: 600000, run: async () => { await sweepExpiredUploads(config, db); } },
    { id: "trash", delay: 600000, run: async () => { await sweepTrash(db, blobs); } },
    { id: "cleanup", delay: 10000, run: async () => { await sweepBlobCleanup(db, blobs, 100, config); } },
    ...(migration ? [migration] : []),
  ], config.jobs!);

  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      await Promise.all([closed, drain()]);
      await db.close();
    });
  }
}
