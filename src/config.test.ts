import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, resolveDatabase, resolveStorage } from "./config";
import { qiniuUploadToken } from "./storage";

test("sqlite is the default and a database url can replace it", () => {
  assert.equal(resolveDatabase({}, "E:/data").kind, "sqlite");
  assert.equal(resolveDatabase({ DATABASE_URL: "postgres://localhost/notes" }, "E:/data").kind, "postgres");
  assert.equal(resolveDatabase({ DATABASE_URL: "mysql://localhost/notes" }, "E:/data").kind, "mysql");
  assert.throws(() => resolveDatabase({ DATABASE_URL: "mongodb://localhost" }, "E:/data"));
});

test("storage can be local files, the database, qiniu, or r2", () => {
  assert.equal(resolveStorage({}).kind, "file");
  assert.equal(resolveStorage({ STORAGE: "database" }).kind, "database");
  const r2 = resolveStorage({
    STORAGE: "r2",
    R2_ENDPOINT: "https://account.r2.cloudflarestorage.com/inkwell",
    R2_API_TOKEN: "token",
  });
  assert.equal(r2.kind, "r2");
  if (r2.kind !== "r2") return;
  assert.equal(r2.endpoint, "https://account.r2.cloudflarestorage.com");
  assert.equal(r2.bucket, "inkwell");
  assert.equal(r2.inlineMaxBytes, 10240);
  const override = resolveStorage({
    STORAGE: "r2",
    R2_ENDPOINT: "https://account.r2.cloudflarestorage.com/inkwell",
    R2_API_TOKEN: "token",
    BLOB_INLINE_MAX_BYTES: "128",
  });
  assert.ok(override.kind === "r2" && override.inlineMaxBytes === 128);
  assert.equal(r2.apiToken, "token");
  const qiniu = resolveStorage({
    STORAGE: "qiniu",
    QINIU_ACCESS_KEY: "access",
    QINIU_SECRET_KEY: "secret",
    QINIU_BUCKET: "vault",
    QINIU_DOMAIN: "https://cdn.example.com/",
    QINIU_ZONE: "z0",
  });
  assert.equal(qiniu.kind, "qiniu");
  if (qiniu.kind !== "qiniu") return;
  assert.equal(qiniu.domain, "https://cdn.example.com");
  assert.equal(qiniu.privateBucket, true);
  const token = qiniuUploadToken(qiniu, "vaults/a/b");
  assert.equal(token.split(":").length, 3);
  assert.ok(token.startsWith("access:"));
});

test("sync policy is loaded at startup and rejects invalid thresholds", () => {
  const env = { SESSION_SECRET: "temporary", DATA_DIR: process.cwd() };
  assert.deepEqual(loadConfig(env).syncPolicy, {
    deleteLimit: 100, deletePercent: 20, deleteMin: 10, emptyWriteLimit: 10, overwriteLimit: 100,
    checkpointBytes: 524288, inlineBytes: 0, deltaBytes: 10240, deltaEdits: 100, deltaAgeMs: 86400000,
    snapshotBytes: 4194304, verifyMs: 300000, batchBytes: 8388608,
  });
  const {syncPolicy} = loadConfig({...env, SYNC_DELTA_MAX_EDITS: "7", SYNC_DELTA_MAX_AGE_MS: "3000", SYNC_DELTA_MAX_BYTES: "256"});
  assert.equal(syncPolicy?.deltaAgeMs, 3000);
  assert.equal(syncPolicy?.deltaEdits, 7);
  assert.equal(syncPolicy?.deltaBytes, 256);
  assert.throws(() => loadConfig({...env, SYNC_DELTA_MAX_BYTES: "-1"}), /SYNC_DELTA_MAX_BYTES/);
});
