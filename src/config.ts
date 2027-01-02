import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface QiniuConfig {
  accessKey: string;
  secretKey: string;
  bucket: string;
  domain: string;
  uploadUrl: string;
  rsUrl: string;
  privateBucket: boolean;
}

export interface R2Config {
  endpoint: string;
  bucket: string;
  /** Stored objects smaller than this many bytes stay in the SQL database. */
  inlineMaxBytes: number;
  accessKeyId: string;
  secretAccessKey: string;
  /** Present until startup exchanges it for the S3 key pair. Never written to git. */
  apiToken: string;
}

export type DatabaseConfig =
  | { kind: "sqlite"; path: string }
  | { kind: "postgres"; url: string }
  | { kind: "mysql"; url: string };

export type StorageConfig =
  | { kind: "file" }
  | { kind: "database" }
  | ({ kind: "qiniu" } & QiniuConfig)
  | ({ kind: "r2" } & R2Config);

export const DEFAULT_INLINE_BLOB_BYTES = 10 * 1024;

export interface AppConfig {
  pool?: import("./pool").PoolSettings;
  cluster?: boolean;
  jobs?: { concurrency: number; lease: number; attempts: number; batch: number; pause: boolean; interval: number };
  port: number;
  dataDir: string;
  sessionSecret: string;
  oidc: OidcConfig | null;
  allowDevLogin: boolean;
  mode: "central" | "single";
  requireEncryption: boolean;
  accessToken: string;
  database: DatabaseConfig;
  storage: StorageConfig;
  sessionTtlMs: number;
  adminKey: string;
  syncPolicy?: import("../shared/src/protocol").SyncPolicy;
  batchSize: number;
}

const QINIU_UPLOAD: Record<string, string> = {
  z0: "https://upload.qiniup.com",
  z1: "https://upload-z1.qiniup.com",
  z2: "https://upload-z2.qiniup.com",
  na0: "https://upload-na0.qiniup.com",
  as0: "https://upload-as0.qiniup.com",
  "cn-east-2": "https://upload-cn-east-2.qiniup.com",
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (env === process.env) loadDotEnv();
  const port = Number(env.PORT ?? 8787);
  const dataDir = env.DATA_DIR ?? join(process.cwd(), "data");
  mkdirSync(dataDir, { recursive: true });
  const issuer = env.OIDC_ISSUER?.trim() ?? "";
  const clientId = env.OIDC_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.OIDC_CLIENT_SECRET?.trim() ?? "";
  const redirectUri = env.OIDC_REDIRECT_URI?.trim() ?? "";
  const oidc = issuer && clientId && clientSecret && redirectUri
    ? { issuer, clientId, clientSecret, redirectUri }
    : null;
  const mode = env.SERVER_MODE?.trim() === "single" ? "single" : "central";
  const allowDevLogin = mode === "central" && env.ALLOW_DEV_LOGIN === "true";
  const ttlHours = Number(env.SESSION_TTL_HOURS ?? "720");
  const sessionTtlMs = Number.isFinite(ttlHours) && ttlHours > 0
    ? Math.min(ttlHours, 24 * 365) * 60 * 60 * 1000
    : 720 * 60 * 60 * 1000;
  const requireEncryption = env.REQUIRE_ENCRYPTION
    ? env.REQUIRE_ENCRYPTION === "true"
    : mode === "central";
  function threshold(name: string, fallback: number): number {
    const value = Number(env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(name + " must be a positive integer");
    return value;
  }
  const storage = resolveStorage(env);
  const database = resolveDatabase(env, dataDir);
  const modeName = env.DEPLOYMENT_MODE?.trim() || "single";
  if (!["single", "cluster"].includes(modeName)) throw new Error("Invalid DEPLOYMENT_MODE");
  const cluster = modeName === "cluster";
  if (cluster && (database.kind === "sqlite" || storage.kind === "file" ||
      !env.SESSION_SECRET?.trim() || !env.ADMIN_KEY?.trim())) {
    throw new Error("Cluster requires PostgreSQL/MySQL, shared storage, SESSION_SECRET and ADMIN_KEY");
  }
  const max = threshold("DB_POOL_MAX", 10);
  const perUser = threshold("DB_POOL_PER_USER", Math.min(max, 3));
  if (perUser > max) throw new Error("DB_POOL_PER_USER exceeds DB_POOL_MAX");
  const batchRaw = Number(env.SYNC_BATCH_SIZE ?? "100");
  const batchSize = Number.isSafeInteger(batchRaw) && batchRaw > 0 ? Math.min(200, batchRaw) : 100;
  return {
    port,
    dataDir,
    sessionSecret: env.SESSION_SECRET?.trim() || loadOrCreateSecret(dataDir),
    oidc,
    allowDevLogin,
    mode,
    requireEncryption,
    accessToken: env.ACCESS_TOKEN?.trim() ?? "",
    database, cluster,
    pool: { max, perUser, idle: threshold("DB_IDLE_TIMEOUT_MS", 30000),
      timeout: threshold("DB_ACQUIRE_TIMEOUT_MS", 3000), queue: threshold("DB_QUEUE_MAX", 100) },
    jobs: { concurrency: threshold("JOB_CONCURRENCY", 2), lease: threshold("JOB_LEASE_MS", 60000),
      attempts: threshold("JOB_MAX_ATTEMPTS", 5), batch: threshold("MIGRATION_BATCH_SIZE", 20),
      pause: env.MIGRATION_PAUSED === "true", interval: threshold("MIGRATION_INTERVAL_MS", 1000) },
    storage,
    sessionTtlMs,
    adminKey: env.ADMIN_KEY?.trim() ?? "",
    batchSize,
    syncPolicy: {
      deleteLimit: threshold("SYNC_DELETE_LIMIT", 100),
      deletePercent: Math.min(100, threshold("SYNC_DELETE_PERCENT", 20)),
      deleteMin: threshold("SYNC_DELETE_MIN", 10),
      emptyWriteLimit: threshold("SYNC_EMPTY_WRITE_LIMIT", 10),
      overwriteLimit: threshold("SYNC_OVERWRITE_LIMIT", 100),
      checkpointBytes: threshold("SYNC_CHECKPOINT_MAX_BYTES", 524288),
      inlineBytes: storage.kind === "r2" ? storage.inlineMaxBytes : 0,
      deltaBytes: threshold("SYNC_DELTA_MAX_BYTES", 10240),
      deltaEdits: threshold("SYNC_DELTA_MAX_EDITS", 100),
      deltaAgeMs: threshold("SYNC_DELTA_MAX_AGE_MS", 86400000),
      snapshotBytes: threshold("SYNC_SNAPSHOT_MAX_BYTES", 4194304),
      verifyMs: threshold("SYNC_VERIFY_INTERVAL_MS", 300000),
      batchBytes: threshold("SYNC_BATCH_MAX_BYTES", 8388608),
    },
  };
}

export function resolveDatabase(env: NodeJS.ProcessEnv, dataDir: string): DatabaseConfig {
  const url = env.DATABASE_URL?.trim() ?? "";
  if (!url || url === "sqlite" || url === "sqlite:" || url === "sqlite://") {
    return { kind: "sqlite", path: join(dataDir, "sync.db") };
  }
  if (url.startsWith("sqlite:") || url.startsWith("sqlite://")) {
    const raw = url.replace(/^sqlite:\/\//, "").replace(/^sqlite:/, "");
    const path = isAbsolute(raw) ? raw : join(dataDir, raw);
    return { kind: "sqlite", path };
  }
  if (url.startsWith("postgres://") || url.startsWith("postgresql://")) return { kind: "postgres", url };
  if (url.startsWith("mysql://")) return { kind: "mysql", url };
  throw new Error("DATABASE_URL must be sqlite:, postgres://, postgresql://, or mysql://");
}

export function resolveStorage(env: NodeJS.ProcessEnv): StorageConfig {
  const kind = (env.STORAGE?.trim() || "file").toLowerCase();
  if (kind === "file" || kind === "database") return { kind };
  if (kind === "r2") return resolveR2(env);
  if (kind !== "qiniu") throw new Error("STORAGE must be file, database, qiniu, or r2");
  const accessKey = env.QINIU_ACCESS_KEY?.trim() ?? "";
  const secretKey = env.QINIU_SECRET_KEY?.trim() ?? "";
  const bucket = env.QINIU_BUCKET?.trim() ?? "";
  const domain = (env.QINIU_DOMAIN?.trim() ?? "").replace(/\/$/, "");
  const zone = env.QINIU_ZONE?.trim() || "z0";
  const uploadUrl = QINIU_UPLOAD[zone];
  if (!accessKey || !secretKey || !bucket || !domain) {
    throw new Error("Qiniu storage requires QINIU_ACCESS_KEY, QINIU_SECRET_KEY, QINIU_BUCKET, and QINIU_DOMAIN");
  }
  if (!uploadUrl) throw new Error(`Unknown Qiniu zone ${zone}. Choices: ${Object.keys(QINIU_UPLOAD).join(", ")}`);
  if (!/^https?:\/\//i.test(domain)) throw new Error("QINIU_DOMAIN must start with http:// or https://");
  return {
    kind: "qiniu",
    accessKey,
    secretKey,
    bucket,
    domain,
    uploadUrl,
    rsUrl: (env.QINIU_RS_URL?.trim() || "https://rs.qiniu.com").replace(/\/$/, ""),
    privateBucket: env.QINIU_PRIVATE !== "false",
  };
}

export function resolveR2(env: NodeJS.ProcessEnv): { kind: "r2" } & R2Config {
  const raw = env.R2_ENDPOINT?.trim() || env.R2_URL?.trim() || "";
  if (!raw) throw new Error("R2 storage requires R2_ENDPOINT");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("R2_ENDPOINT must be an https URL");
  }
  if (url.protocol !== "https:") throw new Error("R2_ENDPOINT must start with https://");
  const pathBucket = url.pathname.split("/").filter(Boolean)[0] ?? "";
  const bucket = env.R2_BUCKET?.trim() || pathBucket;
  if (!bucket) throw new Error("R2 storage requires R2_BUCKET");
  const inlineRaw = Number(env.BLOB_INLINE_MAX_BYTES ?? DEFAULT_INLINE_BLOB_BYTES);
  if (!Number.isSafeInteger(inlineRaw) || inlineRaw < 1 || inlineRaw > 1024 * 1024) {
    throw new Error("BLOB_INLINE_MAX_BYTES must be an integer from 1 to 1048576");
  }
  return {
    kind: "r2",
    endpoint: url.origin,
    bucket,
    inlineMaxBytes: inlineRaw,
    accessKeyId: env.R2_ACCESS_KEY_ID?.trim() ?? "",
    secretAccessKey: env.R2_SECRET_ACCESS_KEY?.trim() ?? "",
    apiToken: env.R2_API_TOKEN?.trim() ?? "",
  };
}

function loadDotEnv(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const file of [join(process.cwd(), ".env"), join(here, "..", ".env")]) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
      const eq = trimmed.indexOf("=");
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key && process.env[key] === undefined) process.env[key] = value;
    }
  }
}

function loadOrCreateSecret(dataDir: string): string {
  const file = join(dataDir, "session.secret");
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (existing) return existing;
  } catch {
    // Generated on first launch.
  }
  const secret = randomBytes(32).toString("base64url");
  writeFileSync(file, secret, { encoding: "utf8", mode: 0o600 });
  return secret;
}
