import { createHash, randomBytes } from "node:crypto";
import type { Task } from "./jobs";
import { observe } from "./metrics";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig, StorageConfig } from "./config";
import { resolveR2 } from "./config";
import type { SyncDb } from "./db";
import { R2Client, resolveR2Credentials } from "./r2";
import { QiniuBlobStore, storedBytes, createBlobStore, HybridBlobStore, type BlobStore } from "./storage";

interface LayoutMarker {
  kind: StorageConfig["kind"];
  inlineMaxBytes: number;
}

interface ListedObject {
  accountId: string;
  fileId: string;
  size: number;
}

interface RemoteStore extends BlobStore {
  list?: () => Promise<ListedObject[]>;
}

const ACCOUNT_ID = /^[0-9a-f-]{36}$/i;
const FILE_ID = /^[0-9a-f]{64}$/;

export async function migrateBlobLayout(config: AppConfig, db: SyncDb, remote?: RemoteStore): Promise<number> {
  const markerPath = join(config.dataDir, "blob-layout.json");
  const previous = readMarker(markerPath);
  if (previous?.kind === "qiniu" && config.storage.kind !== "qiniu") {
    throw new Error("The previous blob layout was Qiniu. Keep Qiniu configured until those objects are copied.");
  }
  const target = config.storage.kind;
  const inlineMax = config.storage.kind === "r2" ? config.storage.inlineMaxBytes : 0;
  const same = previous?.kind === target && (target !== "r2" || previous.inlineMaxBytes === inlineMax);
  const active = remote ?? await openRemote(config);
  const legacyR2 = active && config.storage.kind === "r2"
    ? active
    : await openLegacyR2(previous);

  let moved = 0;
  if (previous?.kind !== target) {
    moved += await moveCheckpoints(config, db, active, legacyR2, previous?.kind);
  }
  if (!(same && target === "file")) {
    const files = listFileBlobs(config.dataDir);
    if (files.length > 0) console.log(`Moving ${files.length} file blobs to ${target}`);
    for (const file of files) {
      const json = readFileSync(file.path, "utf8");
      await place(config, db, active, legacyR2, file.accountId, file.fileId, json);
      moved++;
      if (moved % 50 === 0) console.log(`Moved ${moved} file blobs`);
    }
  }

  for (const row of await db.listBlobs()) {
    if (belongsInDatabase(target, row.content, inlineMax)) continue;
    await place(config, db, active, legacyR2, row.accountId, row.fileId, row.content);
    moved++;
  }

  const listed = legacyR2?.list;
  if (listed && previous?.kind === "r2" && (target !== "r2" || !same)) {
    for (const object of await listed.call(legacyR2)) {
      if (target === "r2" && object.size >= inlineMax) continue;
      let json: string;
      try {
        json = await legacyR2.get(object.accountId, object.fileId);
      } catch (error) {
        if (error instanceof Error && error.message.includes("no content")) continue;
        throw error;
      }
      await place(config, db, active, legacyR2, object.accountId, object.fileId, json);
      moved++;
    }
  }

  writeFileSync(markerPath, JSON.stringify({ kind: target, inlineMaxBytes: inlineMax }, null, 2));
  return moved;
}

// History has its own namespace and is not covered by listBlobs/listFileBlobs.
// Copy and verify it before moving tips. Keep the old copy for rollback. The
// immutable version ID guarantees that a retry addresses the same checkpoint.
async function moveCheckpoints(config: AppConfig, db: SyncDb, remote: RemoteStore | undefined,
  legacy: RemoteStore | undefined, from?: StorageConfig["kind"]) {
  const to = config.storage.kind;
  const files = createBlobStore({ ...config, storage:{kind:"file"} }, db);
  const target = config.storage.kind === "r2" && remote
    ? new HybridBlobStore(db, remote, config.storage.inlineMaxBytes, config.syncPolicy?.checkpointBytes)
    : remote ?? createBlobStore(config, db);
  const keys = new Map<string, [string,string]>();
  for (const {account_id,version_id} of await db.checkpointKeys(from === "r2" || from === "file")) {
    keys.set(account_id + "/" + version_id, [account_id,version_id]);
  }
  const root = join(config.dataDir,"blobs");
  if ((!from || from === "file") && existsSync(root)) {
    for (const account of readdirSync(root)) {
      if (!ACCOUNT_ID.test(account)) continue;
      const dir = join(root,account,"history");
      if (!existsSync(dir)) continue;
      for (const id of readdirSync(dir)) {
        if (FILE_ID.test(id)) keys.set(account + "/" + id,[account,id]);
      }
    }
  }
  let moved = 0;
  for (const [account,id] of keys.values()) {
    if (!ACCOUNT_ID.test(account) || !FILE_ID.test(id)) throw new Error("Invalid checkpoint identifier");
    let body = await db.getVersionBlob(account,id);
    if (body === undefined && from === "r2" && legacy) body = await legacy.getVersion(account,id);
    if (body === undefined) body = await files.getVersion(account,id);
    if (to === "database" && await db.getVersionBlob(account,id) === body) continue;
    await target.putVersion(account,id,body);
    if (await target.getVersion(account,id) !== body) throw new Error("History verification failed, layout not switched");
    moved++;
  }
  return moved;
}

function belongsInDatabase(kind: StorageConfig["kind"], content: string, inlineMax: number): boolean {
  if (kind === "database") return true;
  return kind === "r2" && storedBytes(content) < inlineMax;
}

async function place(
  config: AppConfig,
  db: SyncDb,
  active: RemoteStore | undefined,
  legacyR2: RemoteStore | undefined,
  accountId: string,
  fileId: string,
  json: string,
): Promise<void> {
  const kind = config.storage.kind;
  const inlineMax = kind === "r2" ? config.storage.inlineMaxBytes : 0;
  const bytes = storedBytes(json);
  const keepDb = kind === "database" || (kind === "r2" && bytes < inlineMax);
  const keepR2 = kind === "r2" && bytes >= inlineMax;
  const keepQiniu = kind === "qiniu";
  if (kind === "file") writeFileBlob(config.dataDir, accountId, fileId, json);
  if (keepDb) await db.putBlob(accountId, fileId, json);
  if (keepR2) {
    const remote = active ?? legacyR2;
    if (!remote) throw new Error("R2 storage is not configured");
    await remote.put(accountId, fileId, json);
  }
  if (keepQiniu) {
    if (!active) throw new Error("Qiniu storage is not configured");
    await active.put(accountId, fileId, json);
  }
  if (kind !== "file") removeFileBlob(config.dataDir, accountId, fileId);
  if (!keepDb) await db.deleteBlob(accountId, fileId);
  if (!keepR2) await legacyR2?.delete(accountId, fileId);
}

async function openRemote(config: AppConfig): Promise<RemoteStore | undefined> {
  if (config.storage.kind === "r2") {
    return new R2Client(config.storage.endpoint, config.storage.bucket, config.storage);
  }
  if (config.storage.kind === "qiniu") return new QiniuBlobStore(config.storage);
  return undefined;
}

async function openLegacyR2(previous: LayoutMarker | null): Promise<RemoteStore | undefined> {
  if (previous?.kind !== "r2") return undefined;
  if (process.env.STORAGE?.trim().toLowerCase() === "r2") return undefined;
  let parsed: ReturnType<typeof resolveR2>;
  try {
    parsed = resolveR2(process.env);
  } catch {
    throw new Error("The previous blob layout was R2. Keep the R2 settings for one startup so those objects can be moved.");
  }
  const credentials = await resolveR2Credentials(parsed);
  return new R2Client(parsed.endpoint, parsed.bucket, credentials);
}

function listFileBlobs(dataDir: string): { accountId: string; fileId: string; path: string }[] {
  const root = join(dataDir, "blobs");
  if (!existsSync(root)) return [];
  const found: { accountId: string; fileId: string; path: string }[] = [];
  for (const accountId of readdirSync(root)) {
    if (!ACCOUNT_ID.test(accountId)) continue;
    const dir = join(root, accountId);
    if (!statSync(dir).isDirectory()) continue;
    for (const fileId of readdirSync(dir)) {
      if (!FILE_ID.test(fileId)) continue;
      const path = join(dir, fileId);
      if (!statSync(path).isFile()) continue;
      found.push({ accountId, fileId, path });
    }
  }
  return found;
}

function writeFileBlob(dataDir: string, accountId: string, fileId: string, json: string): void {
  const path = join(dataDir, "blobs", accountId, fileId);
  mkdirSync(join(dataDir, "blobs", accountId), { recursive: true });
  writeFileSync(path, json);
}

function removeFileBlob(dataDir: string, accountId: string, fileId: string): void {
  rmSync(join(dataDir, "blobs", accountId, fileId), { force: true });
}

function readMarker(path: string): LayoutMarker | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<LayoutMarker>;
    if (parsed.kind !== "file" && parsed.kind !== "database" && parsed.kind !== "qiniu" && parsed.kind !== "r2") return null;
    return { kind: parsed.kind, inlineMaxBytes: Number(parsed.inlineMaxBytes) || 0 };
  } catch {
    return null;
  }
}

// Work from live metadata, never from an unscoped bucket listing. A changed
// limit invalidates the checkpoint; old references stay readable until CAS.
export async function migrateInlinePage(db: SyncDb, remote: BlobStore, limit: number,
  batch: number, checkpoint: string, valid: () => Promise<boolean> = async () => true) {
  const prefix = String(limit) + "/";
  const cursor = checkpoint.startsWith(prefix) ? checkpoint.slice(prefix.length) : "";
  if (cursor === "done") return checkpoint;
  const rows = await db.layoutPage(cursor, batch);
  let last = cursor;
  for (const row of rows) {
    const account = row.account_id;
    const file = row.file_id;
    const source = row.physical_id ?? file;
    last = account + ":" + file;
    if (Number(row.pinned)) continue;
    const local = await db.getBlob(account, source);
    if (local !== undefined && storedBytes(local) < limit) continue;
    if (local === undefined && Number(row.size) >= limit && !await db.liveDelta(account, file)) continue;
    let body: string;
    try {
      body = local ?? await remote.get(account, source);
    } catch (error) {
      if (error instanceof Error && error.message.includes("no content")) {
        observe("migration_missing");
        continue;
      }
      throw error;
    }
    const inline = storedBytes(body) < limit;
    if (inline === (local !== undefined)) continue;
    const expected = await db.getObjectHash(account, file);
    if (expected && createHash("sha256").update(body).digest("hex") !== expected) {
      observe("migration_hash_mismatch");
      throw new Error("Migration checksum mismatch");
    }
    const key = randomBytes(32).toString("hex");
    if (!inline) {
      await db.enqueueBlobCleanup(account, "physical", [key], 86400000);
      await remote.put(account, key, body);
      if (await remote.get(account, key) !== body) throw new Error("Migration verification failed");
    }
    if (!await valid()) throw new Error("Migration lease expired");
    const moved = await db.switchLayout(account, file, Number(row.rev), source, key, inline ? body : undefined);
    observe(moved ? "migration_moved" : "migration_conflict");
  }
  return prefix + (rows.length < batch ? "done" : last);
}

export function onlineMigration(config: AppConfig, db: SyncDb): Task | undefined {
  const storage = config.storage;
  if (storage.kind !== "r2" || config.jobs?.pause) return;
  const remote = new R2Client(storage.endpoint, storage.bucket, storage);
  return {
    id: "inline-layout", delay: config.jobs?.interval ?? 1000,
    run: job => migrateInlinePage(db, remote, storage.inlineMaxBytes, config.jobs?.batch ?? 20, job.cursor,
      async () => !!await db.jobs.renew(job, config.jobs?.lease ?? 60000)),
  };
}

// Changing providers requires the old provider to remain accessible. It is a
// separate maintenance operation, not a threshold adjustment.
export async function prepareLayout(config: AppConfig, db: SyncDb) {
  if (config.cluster) return;
  const path = join(config.dataDir, "blob-layout.json");
  const previous = readMarker(path);
  if ((previous && previous.kind !== config.storage.kind) ||
      (!previous && config.storage.kind !== "file" && existsSync(join(config.dataDir, "blobs")))) {
    await migrateBlobLayout(config, db);
  } else if (!previous) {
    writeFileSync(path, JSON.stringify({kind: config.storage.kind, inlineMaxBytes:
      config.storage.kind === "r2" ? config.storage.inlineMaxBytes : 0}));
  }
}
