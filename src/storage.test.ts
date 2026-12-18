import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_INLINE_BLOB_BYTES, type AppConfig } from "./config";
import { openDatabase } from "./db";
import { migrateBlobLayout } from "./migrate";
import { R2Client, parseListObjects, parseObjectKey, presignR2Url } from "./r2";
import { HybridBlobStore, type BlobStore } from "./storage";
import { listTransferUrls } from "./urls";

const account = "123e4567-e89b-12d3-a456-426614174000";
const smallId = "a".repeat(64);
const largeId = "b".repeat(64);

class MemoryStore implements BlobStore {
  readonly objects = new Map<string, string>();

  async put(accountId: string, fileId: string, json: string): Promise<void> {
    this.objects.set(`${accountId}/${fileId}`, json);
  }

  async putInline(accountId: string, fileId: string, json: string): Promise<void> {
    await this.put(accountId, fileId, json);
  }

  async get(accountId: string, fileId: string): Promise<string> {
    const value = this.objects.get(`${accountId}/${fileId}`);
    if (value === undefined) throw new Error("The object store has no content for this file");
    return value;
  }

  async delete(accountId: string, fileId: string): Promise<void> {
    this.objects.delete(`${accountId}/${fileId}`);
  }

  async putVersion(accountId: string, versionId: string, json: string): Promise<void> {
    this.objects.set(`${accountId}/history/${versionId}`, json);
  }

  async getVersion(accountId: string, versionId: string): Promise<string> {
    const value = this.objects.get(`${accountId}/history/${versionId}`);
    if (value === undefined) throw new Error("The object store has no content for this version");
    return value;
  }

  async deleteVersion(accountId: string, versionId: string): Promise<void> {
    this.objects.delete(`${accountId}/history/${versionId}`);
  }
}

function config(dir: string, storage: AppConfig["storage"]): AppConfig {
  return {
    port: 0,
    dataDir: dir,
    sessionSecret: "test",
    oidc: null,
    allowDevLogin: true,
    mode: "central",
    requireEncryption: false,
    accessToken: "",
    database: { kind: "sqlite", path: join(dir, "sync.db") },
    storage,
    sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
    adminKey: "test-admin",
    batchSize: 100,
  };
}

test("default hybrid storage keeps 10239 bytes in SQLite and routes 10240 to R2", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-hybrid-"));
  const db = await openDatabase(config(dir, { kind: "file" }));
  const remote = new MemoryStore();
  const store = new HybridBlobStore(db, remote, DEFAULT_INLINE_BLOB_BYTES);
  const small = "s".repeat(10239);
  const large = "l".repeat(10240);
  await store.put(account, smallId, small);
  await store.put(account, largeId, large);
  assert.equal(await db.getBlob(account, smallId), small);
  assert.equal(await db.getBlob(account, largeId), undefined);
  assert.equal(remote.objects.get(`${account}/${largeId}`), large);
  assert.equal(remote.objects.has(`${account}/${smallId}`), false);
  assert.equal(await store.get(account, smallId), small);
  assert.equal(await store.get(account, largeId), large);
  await store.delete(account, smallId);
  await store.delete(account, largeId);
  assert.equal(await db.getBlob(account, smallId), undefined);
  assert.equal(remote.objects.size, 0);
  await db.close();
});

test("startup moves existing files into the hybrid layout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-migrate-"));
  const appConfig = config(dir, {
    kind: "r2",
    endpoint: "https://example.r2.cloudflarestorage.com",
    bucket: "inkwell",
    inlineMaxBytes: 128,
    accessKeyId: "id",
    secretAccessKey: "secret",
    apiToken: "",
  });
  const db = await openDatabase(appConfig);
  mkdirSync(join(dir, "blobs", account), { recursive: true });
  writeFileSync(join(dir, "blobs", account, smallId), "tiny");
  writeFileSync(join(dir, "blobs", account, largeId), "y".repeat(200));
  const remote = new MemoryStore();
  assert.equal(await migrateBlobLayout(appConfig, db, remote), 2);
  assert.equal(await db.getBlob(account, smallId), "tiny");
  assert.equal(remote.objects.get(`${account}/${largeId}`), "y".repeat(200));
  assert.equal(existsSync(join(dir, "blobs", account, smallId)), false);
  assert.equal(existsSync(join(dir, "blobs", account, largeId)), false);
  assert.equal(await migrateBlobLayout(appConfig, db, remote), 0);
  const marker = JSON.parse(readFileSync(join(dir, "blob-layout.json"), "utf8")) as { kind: string; inlineMaxBytes: number };
  assert.equal(marker.kind, "r2");
  assert.equal(marker.inlineMaxBytes, 128);
  await db.close();
});

test("database storage still accepts every object and file storage can take them back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-db-"));
  const database = config(dir, { kind: "database" });
  const db = await openDatabase(database);
  mkdirSync(join(dir, "blobs", account), { recursive: true });
  writeFileSync(join(dir, "blobs", account, largeId), "notes");
  assert.equal(await migrateBlobLayout(database, db), 1);
  assert.equal(await db.getBlob(account, largeId), "notes");
  assert.equal(existsSync(join(dir, "blobs", account, largeId)), false);
  const files = config(dir, { kind: "file" });
  assert.equal(await migrateBlobLayout(files, db), 1);
  assert.equal(await db.getBlob(account, largeId), undefined);
  assert.equal(existsSync(join(dir, "blobs", account, largeId)), true);
  await db.close();
});

test("presigned r2 urls bind the method, key, and expiry", () => {
  const now = new Date("2026-01-02T03:04:05.000Z");
  const input = {
    endpoint: "https://example.r2.cloudflarestorage.com",
    bucket: "inkwell",
    key: `vaults/${account}/${smallId}`,
    accessKeyId: "access-key",
    secretAccessKey: "secret-key",
    expiresSeconds: 3600,
    now,
  };
  const download = presignR2Url({ ...input, method: "GET" });
  const upload = presignR2Url({ ...input, method: "PUT" });
  assert.equal(download, presignR2Url({ ...input, method: "GET" }));
  assert.notEqual(download, upload);
  const url = new URL(download);
  assert.equal(url.host, "example.r2.cloudflarestorage.com");
  assert.equal(url.pathname, `/inkwell/vaults/${account}/${smallId}`);
  assert.equal(url.searchParams.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
  assert.equal(url.searchParams.get("X-Amz-Expires"), "3600");
  assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "host");
  assert.match(url.searchParams.get("X-Amz-Signature") ?? "", /^[0-9a-f]{64}$/);
  assert.match(url.searchParams.get("X-Amz-Credential") ?? "", /^access-key\/20260102\/auto\/s3\/aws4_request$/);
});

test("r2 list xml identifies vault objects", () => {
  const key = `vaults/${account}/${smallId}`;
  const xml = `<ListBucketResult><Contents><Key>${key}</Key><Size>12</Size></Contents><IsTruncated>false</IsTruncated></ListBucketResult>`;
  const parsed = parseListObjects(xml);
  assert.equal(parsed.truncated, false);
  assert.deepEqual(parseObjectKey(parsed.keys[0]?.key ?? ""), { accountId: account, fileId: smallId });
  assert.equal(parsed.keys[0]?.size, 12);
});

test("forced inline objects stay in the database above the normal threshold", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-"));
  const config = { dataDir: dir } as AppConfig;
  const db = await openDatabase({ ...config, database: { kind: "sqlite", path: join(dir, "sync.db") } } as AppConfig);
  try {
    const remote = new MemoryStore();
    const store = new HybridBlobStore(db, remote, 128);
    const body = JSON.stringify({ v: 0, raw: "x".repeat(2048) });
    await store.putInline(account, largeId, body);
    assert.equal(remote.objects.has(`${account}/${largeId}`), false);
    assert.equal(await db.getBlob(account, largeId), body);
    assert.equal(await store.get(account, largeId), body);
  } finally {
    await db.close();
  }
});

test("an inline upload hint gets a server URL and an inline grant", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inkwell-"));
  const config = {
    dataDir: dir,
    sessionSecret: "test-secret",
    requireEncryption: false,
    database: { kind: "sqlite", path: join(dir, "sync.db") },
    storage: { kind: "r2", endpoint: "", bucket: "", accessKeyId: "", secretAccessKey: "", inlineMaxBytes: 128 },
  } as unknown as AppConfig;
  const db = await openDatabase(config);
  try {
    const listed = await listTransferUrls({
      config,
      db,
      accountId: account,
      vaultName: "配置库",
      origin: "https://sync.example.com",
      downloads: [],
      uploads: [{ fileId: largeId, parentRev: null, bytes: 4096, sha256: "", inline: true }],
    });
    assert.equal(listed.uploads.length, 1);
    assert.match(listed.uploads[0]?.url ?? "", /^https:\/\/sync\.example\.com\/api\/v1\/direct\//);
    const grant = await db.getUploadGrant(account, largeId);
    assert.equal(grant?.kind, "inline");
  } finally {
    await db.close();
  }
});

test("raising the R2 threshold migrates only smaller bodies once and matches upload grants", async (t) => {
  t.mock.method(R2Client.prototype, "deleteStaging", async () => {});
  const dir = mkdtempSync(join(tmpdir(), "inkwell-threshold-"));
  const cfg = config(dir, {
    kind: "r2", endpoint: "https://example.r2.cloudflarestorage.com", bucket: "test",
    inlineMaxBytes: DEFAULT_INLINE_BLOB_BYTES, accessKeyId: "id", secretAccessKey: "secret", apiToken: "",
  });
  const db = await openDatabase(cfg);
  try {
    const objects = [{ fileId: smallId, size: 10239 }, { fileId: largeId, size: 10240 }];
    const remote = Object.assign(new MemoryStore(), {
      list: async () => objects.map(item => ({ ...item, accountId: account })),
    });
    for (const item of objects) await remote.put(account, item.fileId, "x".repeat(item.size));
    writeFileSync(join(dir, "blob-layout.json"), JSON.stringify({ kind: "r2", inlineMaxBytes: 128 }));
    assert.equal(await migrateBlobLayout(cfg, db, remote), 1);
    assert.equal(await db.getBlob(account, smallId), "x".repeat(10239));
    assert.equal(remote.objects.has(`${account}/${smallId}`), false);
    assert.equal(await remote.get(account, largeId), "x".repeat(10240));
    assert.equal(await migrateBlobLayout(cfg, db, remote), 0);
    await listTransferUrls({
      config: cfg, db, accountId: account, vaultName: "test", origin: "https://sync.example.com",
      downloads: [], uploads: objects.map(item => ({ fileId: item.fileId, parentRev: null, bytes: item.size })),
    });
    assert.equal((await db.getUploadGrant(account, smallId))?.kind, "server");
    assert.equal((await db.getUploadGrant(account, largeId))?.kind, "r2-direct");
  } finally {
    await db.close();
  }
});
