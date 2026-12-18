import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { VersionDownload, VersionKind } from "../shared/src/history";
import {
  MAX_BODY_BYTES,
  type DownloadUrl,
  type Encoding,
  type PayloadCipher,
  type RemoteFile,
  type SignedTransfer,
  type UrlConflict,
  type UrlListResponse,
} from "../shared/src/protocol";
import type { AppConfig } from "./config";
import { logSlow } from "./perf";
import type { ObjectRow, SyncDb } from "./db";
import { HttpError } from "./http-error";
import { R2Client, SIGN_R2_CHECKSUM } from "./r2";
import { storedBytes, type BlobStore } from "./storage";

export const URL_TTL_MS = 15 * 60 * 1000;
export const URL_LIST_LIMIT = 200;
const FILE_ID = /^[0-9a-f]{64}$/;

export async function listTransferUrls(input: {
  config: AppConfig;
  db: SyncDb;
  accountId: string;
  vaultName: string;
  origin: string;
  cumulative?: boolean;
  downloads: string[];
  uploads: { fileId: string; parentRev: number | null; bytes: number; sha256?: string; inline?: boolean }[];
  now?: number;
}): Promise<UrlListResponse> {
  if (input.downloads.length > URL_LIST_LIMIT || input.uploads.length > URL_LIST_LIMIT) {
    throw new HttpError(400, "Too many files in one URL list");
  }
  const now = input.now ?? Date.now();
  const downloads: DownloadUrl[] = [];
  const missing: string[] = [];
  for (const fileId of input.downloads) {
    if (!FILE_ID.test(fileId)) throw new HttpError(400, "Invalid file ID");
    const row = await input.db.findObject(input.accountId, fileId);
    if (!row || row.vaultName !== input.vaultName) {
      missing.push(fileId);
      continue;
    }
    const link = await downloadLink(input.config, input.db, input.accountId, fileId, input.origin, now);
    const sha256 = await input.db.getObjectHash(input.accountId, fileId);
    const liveDelta = await input.db.liveDelta(input.accountId, fileId);
    if (liveDelta && !input.cumulative) throw new HttpError(426, "Update Inkwell to read cumulative deltas");
    downloads.push({
      liveDelta,
      ...link,
      pathCipher: JSON.parse(row.pathCipher) as PayloadCipher,
      contentMac: row.contentMac,
      size: row.size,
      mtime: row.mtime,
      updatedAt: row.updatedAt,
      encoding: row.encoding,
      rev: row.rev,
      ...(sha256 ? { sha256 } : {}),
    });
  }
  const uploads: SignedTransfer[] = [];
  const conflicts: UrlConflict[] = [];
  for (const item of input.uploads) {
    if (!FILE_ID.test(item.fileId)) throw new HttpError(400, "Invalid file ID");
    if (!Number.isSafeInteger(item.bytes) || item.bytes < 0 || item.bytes > MAX_BODY_BYTES) {
      throw new HttpError(400, "Invalid upload size");
    }
    const existing = await input.db.findObject(input.accountId, item.fileId);
    if (existing && existing.vaultName !== input.vaultName) {
      conflicts.push({ fileId: item.fileId, reason: "parent_rev", file: remoteFile(existing) });
      continue;
    }
    if (!existing) {
      if (item.parentRev !== null) {
        conflicts.push({ fileId: item.fileId, reason: "deleted", file: null });
        continue;
      }
    } else if (item.parentRev === null || item.parentRev !== existing.rev) {
      conflicts.push({ fileId: item.fileId, reason: "parent_rev", file: remoteFile(existing) });
      continue;
    }
    uploads.push(await uploadLink(input.config, input.db, input.accountId, item.fileId, item.bytes, input.origin, now, item.sha256 ?? "", item.inline === true));
  }
  return { downloads, uploads, conflicts, missing };
}

export async function listVersionDownloads(input: {
  config: AppConfig;
  db: SyncDb;
  accountId: string;
  fileId: string;
  vaultName: string;
  versionIds: string[];
  origin: string;
  now?: number;
}): Promise<VersionDownload[]> {
  if (input.versionIds.length > 20) throw new HttpError(400, "Too many versions in one download");
  const now = input.now ?? Date.now();
  const downloads: VersionDownload[] = [];
  for (const versionId of input.versionIds) {
    if (!FILE_ID.test(versionId)) throw new HttpError(400, "Invalid version id");
    const row = await input.db.findFileVersion(input.accountId, versionId);
    if (!row || row.fileId !== input.fileId || row.vaultName !== input.vaultName) {
      throw new HttpError(404, "This version is not on the server");
    }
    if (row.kind === "delta") {
      const patch = await input.db.getPatch(input.accountId, versionId);
      if (!patch) throw new HttpError(404, "This version was folded into a checkpoint");
    }
    const link = await versionDownloadLink(input.config, input.db, input.accountId, versionId, input.origin, now, row.kind);
    downloads.push({
      fileId: row.fileId,
      versionId: row.versionId,
      url: link.url,
      expiresAt: link.expiresAt,
      pathCipher: JSON.parse(row.pathCipher) as PayloadCipher,
      contentMac: row.contentMac,
      size: row.size,
      mtime: row.mtime,
      createdAt: row.createdAt,
      encoding: row.encoding,
      tipRev: row.tipRev,
      syncTrigger: row.syncTrigger,
      kind: row.kind,
      baseVersionId: row.baseVersionId,
      sealed: row.sealed,
      foldedInto: row.foldedInto,
    });
  }
  return downloads;
}

export function directRequestValid(
  secret: string,
  method: string,
  accountId: string,
  fileId: string,
  expRaw: string,
  sig: string,
  now = Date.now(),
): boolean {
  if (!/^\d+$/.test(expRaw) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp) || exp < now || exp > now + URL_TTL_MS + 5 * 60 * 1000) return false;
  const expected = directSignature(secret, method, accountId, fileId, exp);
  return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export function versionRequestValid(
  secret: string,
  method: string,
  accountId: string,
  versionId: string,
  expRaw: string,
  sig: string,
  now = Date.now(),
): boolean {
  if (!/^\d+$/.test(expRaw) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp) || exp < now || exp > now + URL_TTL_MS + 5 * 60 * 1000) return false;
  const expected = versionSignature(secret, method, accountId, versionId, exp);
  return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export async function serverVersionDownload(blobs: BlobStore, accountId: string, versionId: string): Promise<string> {
  try {
    return await blobs.getVersion(accountId, versionId);
  } catch {
    throw new HttpError(404, "This version is not on the server");
  }
}

export async function acceptServerUpload(
  config: AppConfig,
  db: SyncDb,
  accountId: string,
  fileId: string,
  body: Buffer,
  now = Date.now(),
): Promise<void> {
  const started = Date.now();
  const grant = await freshGrant(db, accountId, fileId, now);
  if (grant.kind !== "server" && grant.kind !== "inline") throw new HttpError(400, "This upload URL does not accept a server body");
  if (body.byteLength !== grant.bytes) throw new HttpError(400, "Uploaded object size does not match");
  const text = body.toString("utf8");
  if (grant.sha256 && sha256Hex(text) !== grant.sha256) throw new HttpError(400, "Uploaded object hash does not match");
  parseStoredCipher(text, config.requireEncryption);
  await db.putUploadBody(accountId, fileId, text);
  logSlow("direct PUT body", Date.now() - started, { fileId: fileId.slice(0, 12), bytes: grant.bytes });
}

export async function serverDownload(blobs: BlobStore, accountId: string, fileId: string): Promise<string> {
  try {
    return await blobs.get(accountId, fileId);
  } catch {
    throw new HttpError(404, "This file is not on the server");
  }
}

export async function finishUpload(
  config: AppConfig,
  db: SyncDb,
  blobs: BlobStore,
  accountId: string,
  fileId: string,
  encoding: Encoding,
  now = Date.now(),
  expectedHash?: string,
): Promise<void> {
  const started = Date.now();
  const grant = await freshGrant(db, accountId, fileId, now);
  if (expectedHash && grant.sha256 !== expectedHash) throw new HttpError(409, "Upload grant changed");
  if (grant.kind === "server" || grant.kind === "inline") {
    const body = await db.getUploadBody(accountId, fileId);
    if (body === undefined) throw new HttpError(400, "The upload has not arrived");
    if (storedBytes(body) !== grant.bytes) throw new HttpError(400, "Uploaded object size does not match");
    if (grant.sha256 && sha256Hex(body) !== grant.sha256) throw new HttpError(400, "Uploaded object hash does not match");
    const cipher = parseStoredCipher(body, config.requireEncryption);
    if ((cipher.v === 0 ? "plain" : "e2ee") !== encoding) {
      throw new HttpError(400, "Ciphertext format does not match the encryption flag");
    }
    if (grant.kind === "inline") await blobs.putInline(accountId, fileId, body);
    else await blobs.put(accountId, fileId, body);
    if (grant.sha256) await db.setObjectHash(accountId, fileId, grant.sha256);
    await db.deleteUploadBody(accountId, fileId);
    logSlow("finish upload", Date.now() - started, { kind: grant.kind, fileId: fileId.slice(0, 12), bytes: grant.bytes });
    return;
  }
  if (grant.kind === "r2-direct") {
    if (grant.sha256) await db.setObjectHash(accountId, fileId, grant.sha256);
    await db.deleteBlob(accountId, fileId);
    logSlow("finish upload", Date.now() - started, { kind: "r2-direct", fileId: fileId.slice(0, 12), bytes: grant.bytes });
    return;
  }
  const remote = openR2(config);
  if (!remote) throw new HttpError(500, "R2 storage is not ready");
  const size = await remote.stagingSize(accountId, fileId);
  if (size === undefined) throw new HttpError(400, "The upload has not arrived");
  if (size !== grant.bytes) throw new HttpError(400, "Uploaded object size does not match");
  await remote.copyStaging(accountId, fileId);
  if (grant.sha256) await db.setObjectHash(accountId, fileId, grant.sha256);
  await db.deleteBlob(accountId, fileId);
  logSlow("finish upload", Date.now() - started, { kind: "r2", fileId: fileId.slice(0, 12), bytes: grant.bytes });
}

export async function discardUpload(config: AppConfig, db: SyncDb, accountId: string, fileId: string): Promise<void> {
  const started = Date.now();
  const grant = await db.getUploadGrant(accountId, fileId);
  if (grant?.kind === "r2") {
    const remote = openR2(config);
    if (remote) await remote.deleteStaging(accountId, fileId);
  }
  await db.deleteUploadGrant(accountId, fileId);
  await db.deleteUploadBody(accountId, fileId);
  logSlow("discard upload", Date.now() - started, { fileId: fileId.slice(0, 12), kind: grant?.kind });
}

async function downloadLink(
  config: AppConfig,
  db: SyncDb,
  accountId: string,
  fileId: string,
  origin: string,
  now: number,
): Promise<SignedTransfer> {
  const exp = now + URL_TTL_MS;
  const inline = await db.getBlob(accountId, fileId);
  const onR2 = config.storage.kind === "r2" && inline === undefined;
  if (onR2) {
    const remote = openR2(config);
    if (!remote) throw new HttpError(500, "R2 storage is not ready");
    return {
      fileId,
      url: remote.presignDownload(accountId, fileId, Math.ceil(URL_TTL_MS / 1000)),
      expiresAt: exp,
    };
  }
  return { fileId, url: serverUrl(config, origin, "GET", accountId, fileId, exp), expiresAt: exp };
}

async function uploadLink(
  config: AppConfig,
  db: SyncDb,
  accountId: string,
  fileId: string,
  bytes: number,
  origin: string,
  now: number,
  sha256: string,
  inline = false,
): Promise<SignedTransfer> {
  const started = Date.now();
  const exp = now + URL_TTL_MS;
  // The client marks small config files as inline so they stay in the database
  // even on R2-backed servers.
  const onR2 = !inline && config.storage.kind === "r2" && bytes >= config.storage.inlineMaxBytes;
  // A brand-new object can be uploaded straight to its final key: there is no
  // previous blob to protect, and skipping the staging copy removes two
  // server -> R2 round trips from every commit.
  const direct = onR2 && (await db.findObject(accountId, fileId)) === undefined;
  await db.putUploadGrant(accountId, fileId, bytes, direct ? "r2-direct" : onR2 ? "r2" : inline ? "inline" : "server", exp, sha256);
  if (onR2) {
    await db.deleteUploadBody(accountId, fileId);
    const remote = openR2(config);
    if (!remote) throw new HttpError(500, "R2 storage is not ready");
    const checksum = SIGN_R2_CHECKSUM && /^[0-9a-f]{64}$/.test(sha256)
      ? Buffer.from(sha256, "hex").toString("base64")
      : "";
    logSlow("upload link", Date.now() - started, { kind: direct ? "r2-direct" : "r2", bytes });
    return {
      fileId,
      url: direct
        ? remote.presignDirectUpload(accountId, fileId, Math.ceil(URL_TTL_MS / 1000), checksum || undefined)
        : remote.presignUpload(accountId, fileId, Math.ceil(URL_TTL_MS / 1000), checksum || undefined),
      expiresAt: exp,
      ...(checksum ? { headers: { "x-amz-checksum-sha256": checksum } } : {}),
    };
  }
  const remote = openR2(config);
  if (remote) await remote.deleteStaging(accountId, fileId);
  logSlow("upload link", Date.now() - started, { kind: inline ? "server-inline" : "server", bytes });
  return { fileId, url: serverUrl(config, origin, "PUT", accountId, fileId, exp), expiresAt: exp };
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function versionDownloadLink(
  config: AppConfig,
  db: SyncDb,
  accountId: string,
  versionId: string,
  origin: string,
  now: number,
  kind: VersionKind,
): Promise<{ url: string; expiresAt: number }> {
  const exp = now + URL_TTL_MS;
  if (kind === "delta") {
    const sig = versionSignature(config.sessionSecret, "GET", accountId, versionId, exp);
    return {
      url: `${origin}/api/v1/direct-version/${accountId}/${versionId}?exp=${exp}&sig=${sig}`,
      expiresAt: exp,
    };
  }
  const inline = await db.getVersionBlob(accountId, versionId);
  const onR2 = config.storage.kind === "r2" && inline === undefined;
  if (onR2) {
    const remote = openR2(config);
    if (!remote) throw new HttpError(500, "R2 storage is not ready");
    return {
      url: remote.presignVersionDownload(accountId, versionId, Math.ceil(URL_TTL_MS / 1000)),
      expiresAt: exp,
    };
  }
  const sig = versionSignature(config.sessionSecret, "GET", accountId, versionId, exp);
  return {
    url: `${origin}/api/v1/direct-version/${accountId}/${versionId}?exp=${exp}&sig=${sig}`,
    expiresAt: exp,
  };
}

function versionSignature(secret: string, method: string, accountId: string, versionId: string, exp: number): string {
  return createHmac("sha256", secret).update(`version\n${method.toUpperCase()}\n${accountId}\n${versionId}\n${exp}`).digest("hex");
}

function serverUrl(config: AppConfig, origin: string, method: string, accountId: string, fileId: string, exp: number): string {
  const sig = directSignature(config.sessionSecret, method, accountId, fileId, exp);
  return `${origin}/api/v1/direct/${accountId}/${fileId}?exp=${exp}&sig=${sig}`;
}

function directSignature(secret: string, method: string, accountId: string, fileId: string, exp: number): string {
  return createHmac("sha256", secret).update(`${method.toUpperCase()}\n${accountId}\n${fileId}\n${exp}`).digest("hex");
}

async function freshGrant(db: SyncDb, accountId: string, fileId: string, now: number): Promise<{ bytes: number; kind: "server" | "inline" | "r2" | "r2-direct"; expiresAt: number; sha256: string }> {
  const grant = await db.getUploadGrant(accountId, fileId);
  if (!grant || grant.expiresAt <= now) throw new HttpError(400, "The upload URL has expired");
  return grant;
}

function parseStoredCipher(text: string, requireEncryption: boolean): PayloadCipher {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Invalid ciphertext");
  }
  if (!value || typeof value !== "object") throw new HttpError(400, "Invalid ciphertext");
  const record = value as { v?: unknown; iv?: unknown; ct?: unknown; raw?: unknown };
  if (record.v === 0) {
    if (requireEncryption) throw new HttpError(400, "The server requires encryption and rejected plaintext");
    if (typeof record.raw !== "string") throw new HttpError(400, "Invalid plaintext");
    return { v: 0, raw: record.raw };
  }
  if (record.v !== 1 || typeof record.iv !== "string" || typeof record.ct !== "string") {
    throw new HttpError(400, "Invalid ciphertext");
  }
  return { v: 1, iv: record.iv, ct: record.ct };
}

function openR2(config: AppConfig): R2Client | null {
  if (config.storage.kind !== "r2") return null;
  const { accessKeyId, secretAccessKey, endpoint, bucket } = config.storage;
  if (!accessKeyId || !secretAccessKey) return null;
  return new R2Client(endpoint, bucket, { accessKeyId, secretAccessKey });
}

function remoteFile(row: ObjectRow): RemoteFile {
  return {
    fileId: row.fileId,
    contentMac: row.contentMac,
    size: row.size,
    mtime: row.mtime,
    updatedAt: row.updatedAt,
    encoding: row.encoding,
    rev: row.rev,
  };
}
