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
    assert.equal((await db.getUploadGrant(account, largeId))?.kind, "r2");
  } finally {
    await db.close();
  }
});

test("online migration resumes, retains old data and ignores a concurrently edited tip", async () => {
  const { migrateInlinePage } = await import("./migrate");
  const dir = mkdtempSync(join(tmpdir(),"inkwell-online-"));
  const db = await openDatabase(config(dir,{kind:"database"}));
  const remote = new MemoryStore();
  const row = {accountId:account, fileId:smallId, pathCipher:"{}",vaultName:"docs",pathMac:"p",
    contentMac:"a",encoding:"plain" as const,size:5,mtime:1};
  try {
    await db.putObjectRevision(row,null,() => remote.put(account,smallId,"first"));
    await db.putObjectRevision({...row,fileId:largeId},null,() => remote.put(account,largeId,"other"));
    const cursor = await migrateInlinePage(db, remote, 10240, 1, "");
    const key = await db.physicalId(account,smallId);
    assert.notEqual(key, smallId);
    assert.equal(await db.getBlob(account,key),"first");
    assert.equal(await remote.get(account,smallId),"first");
    assert.equal(await db.vaultCursor(account,"docs"),2);
    assert.equal(await db.physicalId(account,largeId),largeId);
    await migrateInlinePage(db, remote, 10240, 1, cursor, async () => {
      await db.putObjectRevision({...row,fileId:largeId,contentMac:"b"},1,() => remote.put(account,largeId,"newer"));
      return true;
    });
    assert.equal(await db.physicalId(account,largeId),largeId);
    assert.equal(await remote.get(account,largeId),"newer");
    await migrateInlinePage(db, remote, 3, 2, cursor);
    const next = await db.physicalId(account,smallId);
    assert.notEqual(next,key);
    assert.equal(await remote.get(account,next),"first");
    assert.equal(await db.getBlob(account,key),"first");
  } finally { await db.close(); }
});

test("a stalled R2 copy holds no SQLite lock and a losing upload cannot replace the winner", {timeout:5000}, async t => {
  const { createApp } = await import("./app");
  const cfg = config(mkdtempSync(join(tmpdir(), "inkwell-slow-r2-")), {
    kind:"r2", endpoint:"https://example.invalid", bucket:"fake", accessKeyId:"test", secretAccessKey:"test",
    apiToken:"", inlineMaxBytes:16,
  });
  const db = await openDatabase(cfg);
  const app = createApp({config:cfg,db});
  const token = await db.issueToken(account,60000);
  const post = (path:string, body:unknown) => app.request("/api/v1/"+path, {
    method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(body),
  });
  const latch = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
  };
  const firstCopy = latch();
  const resume = latch();
  const keys: string[] = [];
  t.mock.method(R2Client.prototype, "stagingSize", async () => 100);
  t.mock.method(R2Client.prototype, "copyStaging", async (_account:string,_id:string,key:string) => {
    keys.push(key);
    if (keys.length === 1) { firstCopy.resolve(); await resume.promise; }
  });
  t.mock.method(R2Client.prototype, "deleteStaging", async () => {});
  const upload = async (mac:string) => {
    const page = await post("urls",{vault:"docs",uploads:[{fileId:smallId,bytes:100,parentRev:null}]});
    assert.equal(page.status,200);
    return post("objects/"+smallId+"/commit",{vault:"docs",blobBytes:100,contentMac:mac,
      pathCipher:{v:0,raw:"YQ=="},encoding:"plain",size:60,mtime:1,parentRev:null,
      checkpointCipher:{v:0,raw:Buffer.alloc(60).toString("base64")}});
  };
  try {
    const slow = upload("b".repeat(64));
    await firstCopy.promise;
    assert.equal((await app.request("/readyz")).status,200);
    assert.equal((await upload("c".repeat(64))).status,200);
    resume.resolve();
    assert.equal((await slow).status,409);
    assert.notEqual(keys[0],keys[1]);
    assert.equal(await db.physicalId(account,smallId),keys[1]);
    assert.equal((await db.findObject(account,smallId))?.contentMac,"c".repeat(64));
  } finally { resume.resolve(); await db.close(); }
});

test("switching file and database layouts preserves history checkpoints as well as current bodies", async t => {
  const dir=mkdtempSync(join(tmpdir(),"inkwell-checkpoints-"));
  const file=config(dir,{kind:"file"}), database=config(dir,{kind:"database"});
  const db=await openDatabase(file);
  t.after(async()=>{ await db.close(); (await import("node:fs")).rmSync(dir,{recursive:true,force:true}); });
  const {createBlobStore}=await import("./storage");
  const {prepareLayout}=await import("./migrate");
  const original=createBlobStore(file,db);
  await prepareLayout(file,db);
  await original.put(account,largeId,"current");
  await original.putVersion(account,smallId,"historical");
  await prepareLayout(database,db);
  const target=createBlobStore(database,db);
  assert.equal(await target.get(account,largeId),"current");
  assert.equal(await target.getVersion(account,smallId),"historical");
  const another="c".repeat(64);
  await target.putVersion(account,another,"db history");
  await prepareLayout(file,db);
  assert.equal(await original.getVersion(account,smallId),"historical");
  assert.equal(await original.getVersion(account,another),"db history");
});
