import { timeline, trashItem } from "./timeline";
import { bulkDelete } from "../shared/src/guard";
import { Jobs, jobSchema } from "./jobs";
import { observe } from "./metrics";
import { validatePatch } from "../shared/src/patch";
import { HttpError } from "./http-error";
import type { Conversion, EncryptionCommand, VaultKeyBox, LiveDelta, SyncPolicy, DeltaHead } from "../shared/src/protocol";
import { AsyncLocalStorage } from "node:async_hooks";
import { logSlow } from "./perf";
import { createHash } from "node:crypto";
import { bytesToHex, bytesToBase64Url, randomBytes } from "../shared/src/codec";
import { AUTO_VERSION_LIMIT_DEFAULT, emptyFlush, evaluateFlush, historyVersionsToDrop, type FlushWindow, type SyncTrigger, type VersionKind } from "../shared/src/history";
import type { AppConfig } from "./config";
import { openMysql, openPostgres, openSqlite, type Queryable } from "./sql";

function validConversionProof(box: VaultKeyBox, proof?:string) {
  return typeof proof === "string" && /^[A-Za-z0-9_-]{43}$/.test(proof) &&
    createHash("sha256").update(proof).digest("hex") === box.guard;
}

export interface Account {
  id: string;
  subject: string;
  displayName: string;
  createdAt: number;
}

export type Encoding = "e2ee" | "plain";

export interface ObjectRow {
  accountId: string;
  fileId: string;
  vaultName: string;
  pathCipher: string;
  contentMac: string;
  size: number;
  mtime: number;
  updatedAt: number;
  encoding: Encoding;
  rev: number;
  pathMac: string;
}

export interface ChangeRow {
  seq: number;
  op: "upsert" | "delete";
  fileId: string;
  rev: number;
  contentMac: string;
  size: number;
  mtime: number;
  updatedAt: number;
  encoding: Encoding;
}

export interface HistoryWriteResult {
  droppedVersionIds: string[];
  versionId: string | null;
  historyKind: VersionKind | null;
  flush: FlushWindow;
}

export function noHistory(): HistoryWriteResult {
  return { droppedVersionIds: [], versionId: null, historyKind: null, flush: emptyFlush() };
}

/** The tip moved after a checkpoint body was chosen. The checkpoint transaction rolls back. */
export class TipMovedError extends Error {
  readonly current: ObjectRow | null;

  constructor(current: ObjectRow | null) {
    super("The remote copy changed since this device last synced");
    this.name = "TipMovedError";
    this.current = current;
  }
}

export type PutRevisionResult =
  | { status: "created" | "updated" | "unchanged"; row: ObjectRow; history: HistoryWriteResult }
  | { status: "conflict"; reason: "parent_rev" | "deleted"; current: ObjectRow | null };

export interface FileVersionRow {
  accountId: string;
  versionId: string;
  fileId: string;
  vaultName: string;
  pathCipher: string;
  contentMac: string;
  size: number;
  mtime: number;
  createdAt: number;
  encoding: Encoding;
  tipRev: number;
  syncTrigger: SyncTrigger;
  kind: VersionKind;
  baseVersionId: string;
  sealed: boolean;
  foldedInto: string;
  patchBytes: number;
}

export interface RetentionRow {
  autoLimit: number;
  manualLimit: number | null;
}

export interface VaultStatRow {
  id: string;
  name: string;
  files: number;
  bytes: number;
  lastSyncAt: number;
  encrypted: boolean;
}

export interface RecentRow {
  vaultName: string;
  size: number;
  updatedAt: number;
  encoding: Encoding;
}

interface AccountRow {
  id: string;
  subject: string;
  display_name: string;
  created_at: number | string;
}

interface ObjectSqlRow {
  account_id: string;
  file_id: string;
  vault_name: string | null;
  path_cipher: string;
  content_mac: string;
  size: number | string;
  mtime: number | string;
  updated_at: number | string;
  encoding: string | null;
  rev: number | string | null;
  path_mac?: string | null;
}

interface ChangeSqlRow {
  seq: number | string;
  op: string;
  file_id: string;
  rev: number | string | null;
  content_mac: string | null;
  size: number | string | null;
  mtime: number | string | null;
  updated_at: number | string;
  encoding: string | null;
}

const OBJECT_COLUMNS = "account_id, file_id, vault_name, path_cipher, content_mac, size, mtime, updated_at, encoding, rev, path_mac";
const VERSION_COLUMNS = "account_id, version_id, file_id, vault_name, path_cipher, content_mac, size, mtime, created_at, encoding, tip_rev, sync_trigger, kind, base_version_id, sealed, folded_into, patch_bytes";

interface VersionSqlRow {
  account_id: string;
  version_id: string;
  file_id: string;
  vault_name: string | null;
  path_cipher: string;
  content_mac: string;
  size: number | string;
  mtime: number | string;
  created_at: number | string;
  encoding: string | null;
  tip_rev: number | string | null;
  sync_trigger: string | null;
  kind: string | null;
  base_version_id: string | null;
  sealed: number | string | null;
  folded_into: string | null;
  patch_bytes: number | string | null;
}

export class SyncDb {
  private txTail: Promise<void> = Promise.resolve();
  private readonly inTransaction = new AsyncLocalStorage<boolean>();
  private readonly sql: Queryable;

  readonly jobs: Jobs;
  constructor(raw: Queryable) {
    this.sql = raw.exclusive ? raw : this.serialize(raw);
    this.jobs = new Jobs(this.sql);
  }

  get dialect(): Queryable["dialect"] {
    return this.sql.dialect;
  }

  /**
   * On SQLite every statement and transaction shares one database connection, so a plain
   * query issued while a transaction is open would silently join that transaction.
   * Serialize all access; statements inside a transaction re-enter without locking.
   */
  private serialize(raw: Queryable): Queryable {
    const guarded = <T>(work: () => Promise<T>): Promise<T> => {
      return this.inTransaction.getStore() ? work() : this.withLock("statement", work);
    };
    return {
      dialect: raw.dialect,
      exec: (statement) => guarded(() => raw.exec(statement)),
      get: <T>(statement: string, params?: unknown[]) => guarded(() => raw.get<T>(statement, params)),
      all: <T>(statement: string, params?: unknown[]) => guarded(() => raw.all<T>(statement, params)),
      run: (statement, params) => guarded(() => raw.run(statement, params)),
      close: () => guarded(() => raw.close()),
    };
  }

  private async withLock<T>(label: string, work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.txTail;
    this.txTail = new Promise<void>((resolve) => { release = resolve; });
    const waiting = Date.now();
    await previous;
    observe("sqlite_queue_wait", Date.now() - waiting);
    logSlow("db lock wait", Date.now() - waiting, { op: label }, 200);
    try {
      return await work();
    } finally {
      release();
    }
  }

  private async transaction<T>(label: string, work: () => Promise<T>): Promise<T> {
    if (this.inTransaction.getStore()) throw new Error("Nested transaction");
    const started = Date.now();
    try {
      const execute = () => this.inTransaction.run(true, async () => {
        const acquired = Date.now();
        await this.beginWrite();
        try {
          const result = await work();
          await this.sql.exec("COMMIT");
          return result;
        } catch (error) {
          try {
            observe("rollback");
            await this.sql.exec("ROLLBACK");
          } catch {
            // The transaction may already be closed.
          }
          throw error;
        } finally { observe("transaction_hold", Date.now() - acquired); }
      });
      return await (this.sql.exclusive ? this.sql.exclusive(execute) : this.withLock(label, execute));
    } finally {
      observe("transaction_total", Date.now() - started);
      logSlow(`tx ${label}`, Date.now() - started);
    }
  }

  async throttled(key: string, limit: number, windowMs: number) {
    return this.transaction("loginBucket", async () => {
      const now = Date.now();
      const suffix = this.dialect === "mysql" ? "ON DUPLICATE KEY UPDATE hits=hits" : "ON CONFLICT(bucket_id) DO NOTHING";
      await this.sql.run(`INSERT INTO login_buckets(bucket_id,expires_at,hits) VALUES(?,?,0) ${suffix}`, [key,now+windowMs]);
      await this.sql.run(`UPDATE login_buckets SET hits=CASE WHEN expires_at<=? THEN 1 ELSE hits+1 END,
        expires_at=CASE WHEN expires_at<=? THEN ? ELSE expires_at END WHERE bucket_id=?`, [now,now,now+windowMs,key]);
      const row = await this.sql.get<{hits:number}>("SELECT hits FROM login_buckets WHERE bucket_id=?", [key]);
      return Number(row?.hits) > limit;
    });
  }

  poolStats() { return this.sql.poolStats?.() ?? { max: 1 }; }
  async ping() { await this.sql.get("SELECT 1 AS ok"); }

  async close(): Promise<void> {
    await this.sql.close();
  }

  async findAccountBySubject(subject: string): Promise<Account | undefined> {
    const row = await this.sql.get<AccountRow>(
      "SELECT id, subject, display_name, created_at FROM accounts WHERE subject = ?",
      [subject],
    );
    return mapAccount(row);
  }

  async findAccount(id: string): Promise<Account | undefined> {
    const row = await this.sql.get<AccountRow>(
      "SELECT id, subject, display_name, created_at FROM accounts WHERE id = ?",
      [id],
    );
    return mapAccount(row);
  }

  async upsertAccount(subject: string, displayName: string): Promise<Account> {
    const existing = await this.findAccountBySubject(subject);
    if (existing) {
      await this.sql.run("UPDATE accounts SET display_name = ? WHERE id = ?", [displayName, existing.id]);
      return { ...existing, displayName };
    }
    const account: Account = {
      id: crypto.randomUUID(),
      subject,
      displayName,
      createdAt: Date.now(),
    };
    try {
      await this.sql.run(
        "INSERT INTO accounts (id, subject, display_name, created_at) VALUES (?, ?, ?, ?)",
        [account.id, account.subject, account.displayName, account.createdAt],
      );
    } catch (error) {
      if (!isUniqueError(error)) throw error;
      const winner = await this.findAccountBySubject(subject);
      if (!winner) throw error;
      return winner;
    }
    return account;
  }

  async ensureSingleAccount(): Promise<Account> {
    return this.upsertAccount("single:default", "Single account");
  }

  async createDeviceCode(code: string, expiresAt: number): Promise<void> {
    await this.sql.run("INSERT INTO device_codes (code, account_id, expires_at) VALUES (?, NULL, ?)", [code, expiresAt]);
  }

  async claimDeviceCode(code: string, accountId: string): Promise<boolean> {
    const changes = await this.sql.run(
      "UPDATE device_codes SET account_id = ? WHERE code = ? AND account_id IS NULL AND expires_at > ?",
      [accountId, code, Date.now()],
    );
    return changes > 0;
  }

  async createLoginCode(code: string, accountId: string, state: string, expiresAt: number): Promise<void> {
    await this.sql.run("DELETE FROM login_codes WHERE expires_at <= ?", [Date.now()]);
    await this.sql.run(
      "INSERT INTO login_codes (code, account_id, state, expires_at) VALUES (?, ?, ?, ?)",
      [code, accountId, state, expiresAt],
    );
  }

  async takeLoginCode(code: string, state: string): Promise<string | undefined> {
    const row = await this.sql.get<{ account_id: string; state: string; expires_at: number | string }>(
      "SELECT account_id, state, expires_at FROM login_codes WHERE code = ?",
      [code],
    );
    if (!row) return undefined;
    if (!(await this.sql.run("DELETE FROM login_codes WHERE code = ?", [code]))) return undefined;
    if (Number(row.expires_at) <= Date.now() || row.state !== state) return undefined;
    return row.account_id;
  }

  async takeDeviceAccount(code: string): Promise<string | null | undefined> {
    const row = await this.sql.get<{ account_id: string | null; expires_at: number | string }>(
      "SELECT account_id, expires_at FROM device_codes WHERE code = ?",
      [code],
    );
    if (!row || Number(row.expires_at) <= Date.now()) {
      if (row) await this.sql.run("DELETE FROM device_codes WHERE code = ?", [code]);
      return undefined;
    }
    if (!row.account_id) return null;
    if (!(await this.sql.run("DELETE FROM device_codes WHERE code = ?", [code]))) return undefined;
    return row.account_id;
  }

  async createPairingCode(input: {
    code: string;
    displayCode: string;
    accountId: string;
    label: string;
    secretHash: string;
    secretSalt: string;
    createdAt: number;
  }): Promise<void> {
    await this.sql.run(
      "INSERT INTO pairing_codes (code, display_code, account_id, label, secret_hash, secret_salt, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)",
      [input.code, input.displayCode, input.accountId, input.label, input.secretHash, input.secretSalt, input.createdAt],
    );
  }

  async listPairingCodes(): Promise<Array<{
    code: string;
    displayCode: string;
    accountId: string;
    label: string;
    createdAt: number;
    lastUsedAt: number;
  }>> {
    const rows = await this.sql.all<{
      code: string;
      display_code: string | null;
      account_id: string;
      label: string | null;
      created_at: number | string | null;
      last_used_at: number | string | null;
    }>("SELECT code, display_code, account_id, label, created_at, last_used_at FROM pairing_codes ORDER BY created_at DESC");
    return rows.map((row) => ({
      code: row.code,
      displayCode: row.display_code || row.code,
      accountId: row.account_id,
      label: row.label ?? "",
      createdAt: Number(row.created_at ?? 0),
      lastUsedAt: Number(row.last_used_at ?? 0),
    }));
  }

  async findPairingCode(code: string): Promise<{
    code: string;
    displayCode: string;
    accountId: string;
    label: string;
    secretHash: string;
    secretSalt: string;
  } | undefined> {
    const row = await this.sql.get<{
      code: string;
      display_code: string | null;
      account_id: string;
      label: string | null;
      secret_hash: string | null;
      secret_salt: string | null;
    }>("SELECT code, display_code, account_id, label, secret_hash, secret_salt FROM pairing_codes WHERE code = ?", [code]);
    if (!row || !row.secret_hash || !row.secret_salt) return undefined;
    return {
      code: row.code,
      displayCode: row.display_code || row.code,
      accountId: row.account_id,
      label: row.label ?? "",
      secretHash: row.secret_hash,
      secretSalt: row.secret_salt,
    };
  }

  async touchPairingCode(code: string, at: number): Promise<void> {
    await this.sql.run("UPDATE pairing_codes SET last_used_at = ? WHERE code = ?", [at, code]);
  }

  async deletePairingCode(code: string): Promise<boolean> {
    return (await this.sql.run("DELETE FROM pairing_codes WHERE code = ?", [code])) > 0;
  }

  async resetPairingSecret(code: string, secretHash: string, secretSalt: string): Promise<boolean> {
    return (await this.sql.run(
      "UPDATE pairing_codes SET secret_hash = ?, secret_salt = ? WHERE code = ?",
      [secretHash, secretSalt, code],
    )) > 0;
  }

  async findPairingCodeByAccount(accountId: string): Promise<string | undefined> {
    const row = await this.sql.get<{ code: string; display_code: string | null }>(
      "SELECT code, display_code FROM pairing_codes WHERE account_id = ? ORDER BY created_at DESC LIMIT 1",
      [accountId],
    );
    return row ? (row.display_code || row.code) : undefined;
  }

  async enqueueBlobCleanup(accountId: string, kind: "file" | "version" | "physical" | "upload", ids: string[], delay = 0) {
    const suffix = this.dialect === "mysql" ? "ON DUPLICATE KEY UPDATE key_id=key_id" : "ON CONFLICT(account_id,kind,key_id) DO NOTHING";
    for (const id of ids) {
      await this.sql.run(`INSERT INTO blob_cleanup(account_id,kind,key_id,attempts,next_at,last_error)
        VALUES (?,?,?,0,?,'') ${suffix}`, [accountId,kind,id,Date.now()+delay]);
    }
  }

  async physicalId(account: string, file: string) {
    const ref = await this.sql.get<{physical_id:string}>(
      "SELECT physical_id FROM blob_refs WHERE account_id=? AND file_id=?", [account,file]);
    return ref?.physical_id ?? file;
  }

  // Called only inside the revision transaction. Staged objects start with a delayed GC ticket.
  async publishBlob(account: string, file: string, key: string, pinned = false, retireLegacy = false) {
    const old = await this.physicalId(account,file);
    await this.sql.run("DELETE FROM blob_refs WHERE account_id=? AND file_id=?", [account,file]);
    await this.sql.run("INSERT INTO blob_refs(account_id,file_id,physical_id,pinned) VALUES(?,?,?,?)",
      [account,file,key,pinned ? 1 : 0]);
    await this.completeBlobCleanup(account,"physical",key);
    if (old !== key && (retireLegacy || old !== file || await this.sql.get(
      "SELECT file_id FROM objects WHERE account_id=? AND file_id=? AND rev>1", [account,file]))) {
      await this.enqueueBlobCleanup(account,"physical",[old],86400000);
    }
  }

  async referenced(account: string, key: string) {
    return !!await this.sql.get(`SELECT file_id FROM blob_refs WHERE account_id=? AND physical_id=?
      UNION ALL SELECT file_id FROM objects WHERE account_id=? AND file_id=? AND NOT EXISTS
        (SELECT 1 FROM blob_refs WHERE account_id=? AND file_id=?)
      UNION ALL SELECT file_id FROM trash WHERE account_id=? AND file_id=? AND NOT EXISTS
        (SELECT 1 FROM blob_refs WHERE account_id=? AND file_id=?)`,
      [account,key, account,key, account,key, account,key, account,key]);
  }

  async cleanupStats() {
    const row = await this.sql.get<{ total: number; oldest: number | null; retried: number }>(
      "SELECT COUNT(*) AS total, MIN(next_at) AS oldest, SUM(CASE WHEN attempts>0 THEN 1 ELSE 0 END) AS retried FROM blob_cleanup");
    return { queued: Number(row?.total ?? 0), retried: Number(row?.retried ?? 0),
      oldestOverdueMs: row?.oldest ? Math.max(0, Date.now() - Number(row.oldest)) : 0 };
  }

  async detachDeleted(account: string, file: string) {
    return this.transaction("detachDeleted", async () => {
      if (await this.lockTip(account,file) || await this.sql.get("SELECT file_id FROM trash WHERE account_id=? AND file_id=?", [account,file])) return;
      const key = await this.physicalId(account,file);
      await this.sql.run("DELETE FROM blob_refs WHERE account_id=? AND file_id=?", [account,file]);
      await this.deleteObjectHash(account,file);
      await this.enqueueBlobCleanup(account,"physical",[key], 3600000);
    });
  }

  async layoutPage(cursor: string, limit: number) {
    const [account="", file=""] = cursor.split(":");
    return this.sql.all<{account_id:string; file_id:string; rev:number; physical_id:string|null; pinned:number|null; size:number}>(
      `SELECT o.account_id,o.file_id,o.rev,r.physical_id,r.pinned,o.size FROM objects o
       LEFT JOIN blob_refs r ON o.account_id=r.account_id AND o.file_id=r.file_id
       WHERE o.account_id>? OR (o.account_id=? AND o.file_id>?)
       ORDER BY o.account_id,o.file_id LIMIT ?`, [account,account,file,limit]);
  }

  async switchLayout(account: string, file: string, rev: number, old: string, key: string, inline?: string) {
    return this.transaction("switchLayout", async () => {
      const row = await this.lockTip(account,file);
      if (row?.rev !== rev || await this.physicalId(account,file) !== old) return false;
      if (inline !== undefined) await this.putBlob(account,key,inline);
      await this.publishBlob(account,file,key,false,true);
      return true;
    });
  }

  async listBlobCleanup(limit: number, now: number): Promise<Array<{
    accountId: string;
    kind: "file" | "version" | "physical" | "upload";
    keyId: string;
    attempts: number;
  }>> {
    const rows = await this.sql.all<{
      account_id: string;
      kind: string;
      key_id: string;
      attempts: number | string | null;
    }>("SELECT account_id, kind, key_id, attempts FROM blob_cleanup WHERE next_at <= ? ORDER BY next_at LIMIT ?", [now, limit]);
    return rows.map((row) => ({
      accountId: row.account_id,
      kind: row.kind === "version" ? "version" : row.kind === "physical" ? "physical" : row.kind === "upload" ? "upload" : "file",
      keyId: row.key_id,
      attempts: Number(row.attempts ?? 0),
    }));
  }

  async completeBlobCleanup(accountId: string, kind: "file" | "version" | "physical" | "upload", keyId: string): Promise<void> {
    await this.sql.run("DELETE FROM blob_cleanup WHERE account_id = ? AND kind = ? AND key_id = ?", [accountId, kind, keyId]);
  }

  async retryBlobCleanup(accountId: string, kind: "file" | "version" | "physical" | "upload", keyId: string, attempts: number, nextAt: number, error: string): Promise<void> {
    await this.sql.run(
      "UPDATE blob_cleanup SET attempts = ?, next_at = ?, last_error = ? WHERE account_id = ? AND kind = ? AND key_id = ?",
      [attempts, nextAt, error.slice(0, 500), accountId, kind, keyId],
    );
  }

  async deleteAccountData(accountId: string): Promise<{ fileIds: string[]; versionIds: string[] }> {
    const files = await this.sql.all<{ file_id: string }>("SELECT file_id FROM objects WHERE account_id = ?", [accountId]);
    const trashed = await this.sql.all<{ file_id: string }>("SELECT file_id FROM trash WHERE account_id = ?", [accountId]);
    const versions = await this.sql.all<{ version_id: string }>("SELECT version_id FROM file_versions WHERE account_id = ?", [accountId]);
    const fileIds = [...new Set([...files, ...trashed].map((row) => row.file_id))];
    const versionIds = versions.map((row) => row.version_id);
    await this.transaction("deleteAccountData", async () => {
      await this.enqueueBlobCleanup(accountId,"file",fileIds);
      await this.enqueueBlobCleanup(accountId,"version",versionIds);
      for (const table of [
        "live_deltas",
        "version_patches",
        "version_blobs",
        "file_versions",
        "file_retention",
        "changes",
        "vault_cursors",
        "objects",
        "blobs",
        "upload_grants",
        "upload_bodies",
        "trash",
        "object_hashes",
        "vault_policies",
        "account_policies",
        "credentials",
        "login_ids",
        "api_tokens",
        "device_codes",
        "login_codes",
        "pairing_codes",
      ]) {
        await this.sql.run(`DELETE FROM ${table} WHERE account_id = ?`, [accountId]);
      }
      await this.sql.run("DELETE FROM accounts WHERE id = ?", [accountId]);
    });
    return { fileIds, versionIds };
  }

  async upsertCredential(accountId: string, authKey: string): Promise<void> {
    const now = Date.now();
    const existing = await this.findAuthKey(accountId);
    if (existing) {
      await this.sql.run("UPDATE credentials SET auth_key = ?, updated_at = ? WHERE account_id = ?", [authKey, now, accountId]);
      return;
    }
    await this.sql.run(
      "INSERT INTO credentials (account_id, auth_key, updated_at) VALUES (?, ?, ?)",
      [accountId, authKey, now],
    );
  }

  async findAuthKey(accountId: string): Promise<string | undefined> {
    const row = await this.sql.get<{ auth_key: string }>(
      "SELECT auth_key FROM credentials WHERE account_id = ?",
      [accountId],
    );
    return row?.auth_key;
  }

  async hasCredential(accountId: string): Promise<boolean> {
    return Boolean(await this.findAuthKey(accountId));
  }

  async issueToken(accountId: string, ttlMs: number): Promise<string> {
    const token = bytesToBase64Url(randomBytes(32));
    const now = Date.now();
    await this.sql.run(
      "INSERT INTO api_tokens (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      [hashToken(token), accountId, now, now + ttlMs],
    );
    return token;
  }

  async findAccountByToken(token: string): Promise<string | undefined> {
    if (!token || token.length > 200) return undefined;
    const row = await this.sql.get<{ account_id: string; expires_at: number | string | null }>(
      "SELECT account_id, expires_at FROM api_tokens WHERE token_hash = ?",
      [hashToken(token)],
    );
    if (!row) return undefined;
    if (Number(row.expires_at) <= Date.now()) {
      await this.sql.run("DELETE FROM api_tokens WHERE token_hash = ?", [hashToken(token)]);
      return undefined;
    }
    return row.account_id;
  }

  async revokeToken(token: string): Promise<void> {
    if (!token || token.length > 200) return;
    await this.sql.run("DELETE FROM api_tokens WHERE token_hash = ?", [hashToken(token)]);
  }

  async listObjects(accountId: string, vaultName: string): Promise<ObjectRow[]> {
    const rows = await this.sql.all<ObjectSqlRow>(`
      SELECT ${OBJECT_COLUMNS}
      FROM objects WHERE account_id = ? AND vault_name = ? ORDER BY file_id
    `, [accountId, vaultName]);
    return rows.map(mapObject);
  }

  async findObject(accountId: string, fileId: string): Promise<ObjectRow | undefined> {
    const row = await this.sql.get<ObjectSqlRow>(`
      SELECT ${OBJECT_COLUMNS}
      FROM objects WHERE account_id = ? AND file_id = ?
    `, [accountId, fileId]);
    return row ? mapObject(row) : undefined;
  }

  async vaultCursor(accountId: string, vaultName: string): Promise<number> {
    const row = await this.sql.get<{ seq: number | string }>(
      "SELECT seq FROM vault_cursors WHERE account_id = ? AND vault_name = ?",
      [accountId, vaultName],
    );
    return Number(row?.seq ?? 0);
  }

  timeline(account: string, vault: string, at?: number, cursor?: number, summary?: boolean) {
    return timeline(this, this.sql, account, vault, at, cursor, summary);
  }

  trashItem(account: string, vault: string, id: string) {
    return trashItem(this, this.sql, account, vault, id);
  }

  // Poll by immutable ID. A deleted or foreign vault must never look like an empty one.
  async checkVault(accountId: string, vaultId: string) {
    const row = await this.sql.get<{
      vault_name: string; encrypted: number; converting: Conversion | ""; key_box: string | null; seq: number | string | null;
      max_files: number; max_bytes: number; trash_days: number | null; trash_max_files: number | null;
    }>(`SELECT v.vault_name, v.encrypted, v.key_box, v.converting, v.max_files, v.max_bytes, c.seq, a.trash_days, a.trash_max_files
        FROM vault_policies v
        LEFT JOIN vault_cursors c ON c.account_id=v.account_id AND c.vault_name=v.vault_name
        LEFT JOIN account_policies a ON a.account_id=v.account_id
        WHERE v.account_id=? AND v.vault_id=?`, [accountId, vaultId]);
    if (!row) return undefined;
    return {
      name: row.vault_name, encrypted: Number(row.encrypted) === 1, cursor: Number(row.seq ?? 0),
      conversion: row.converting, keyTag: row.key_box ? (JSON.parse(row.key_box) as VaultKeyBox).guard : undefined,
      limits: {
        trashDays: Number(row.trash_days ?? 30), trashMaxFiles: Number(row.trash_max_files ?? 200),
        maxFiles: Number(row.max_files ?? 0), maxBytes: Number(row.max_bytes ?? 0),
      },
    };
  }

  async listChanges(accountId: string, vaultName: string, since: number, limit: number, snapshotHead?: number): Promise<{
    changes: ChangeRow[];
    cursor: number;
    more: boolean;
  }> {
    const head = snapshotHead ?? await this.vaultCursor(accountId, vaultName);
    if (since >= head) return { changes: [], cursor: head, more: false };
    const rows = await this.sql.all<ChangeSqlRow>(`
      SELECT seq, op, file_id, rev, content_mac, size, mtime, updated_at, encoding
      FROM changes
      WHERE account_id = ? AND vault_name = ? AND seq > ? AND seq <= ?
      ORDER BY seq
      LIMIT ?
    `, [accountId, vaultName, since, head, limit + 1]);
    const more = rows.length > limit;
    const page = more ? rows.slice(0, limit) : rows;
    const cursor = more ? Number(page[page.length - 1]?.seq ?? since) : head;
    return { changes: page.map(mapChange), cursor, more };
  }

  async listPlainPaths(accountId: string) {
    return this.sql.all<{ vault_name: string; path_cipher: string }>(
      "SELECT vault_name, path_cipher FROM objects WHERE account_id = ? AND encoding = 'plain'",
      [accountId],
    );
  }

  async listVaultStats(accountId: string): Promise<VaultStatRow[]> {
    const objectRows = await this.sql.all<{ name: string | null; files: number | string; bytes: number | string; last_sync: number | string; encrypted: number | string }>(`
      SELECT vault_name AS name, COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes, MAX(updated_at) AS last_sync,
        MAX(CASE WHEN encoding = 'e2ee' THEN 1 ELSE 0 END) AS encrypted
      FROM objects WHERE account_id = ?
      GROUP BY vault_name
    `, [accountId]);
    const policies = await this.sql.all<{ vault_name: string; encrypted: number | string; vault_id: string | null }>(
      "SELECT vault_name, encrypted, vault_id FROM vault_policies WHERE account_id = ?",
      [accountId],
    );
    const map = new Map<string, VaultStatRow>();
    for (const policy of policies) {
      const id = policy.vault_id || await this.assignVaultId(accountId, policy.vault_name);
      map.set(policy.vault_name, {
        id,
        name: policy.vault_name,
        files: 0,
        bytes: 0,
        lastSyncAt: 0,
        encrypted: Number(policy.encrypted) === 1,
      });
    }
    for (const row of objectRows) {
      const name = row.name ?? "";
      if (!name) continue;
      const current = map.get(name) ?? {
        id: await this.rememberVault(accountId, name, Number(row.encrypted) === 1),
        name,
        files: 0,
        bytes: 0,
        lastSyncAt: 0,
        encrypted: false,
      };
      current.files = Number(row.files);
      current.bytes = Number(row.bytes);
      current.lastSyncAt = Number(row.last_sync);
      current.encrypted = current.encrypted || Number(row.encrypted) === 1;
      map.set(name, current);
    }
    return [...map.values()].sort((a, b) => b.lastSyncAt - a.lastSyncAt);
  }

  async findVaultById(accountId: string, vaultId: string): Promise<{ id: string; name: string; encrypted: boolean } | undefined> {
    const row = await this.sql.get<{ vault_name: string; encrypted: number | string; vault_id: string }>(
      "SELECT vault_name, encrypted, vault_id FROM vault_policies WHERE account_id = ? AND vault_id = ?",
      [accountId, vaultId],
    );
    if (!row?.vault_id) return undefined;
    return { id: row.vault_id, name: row.vault_name, encrypted: Number(row.encrypted) === 1 };
  }

  async findVaultByName(accountId: string, vaultName: string): Promise<{ id: string; name: string; encrypted: boolean } | undefined> {
    const row = await this.sql.get<{ vault_name: string; encrypted: number | string; vault_id: string | null }>(
      "SELECT vault_name, encrypted, vault_id FROM vault_policies WHERE account_id = ? AND vault_name = ?",
      [accountId, vaultName],
    );
    if (!row) return undefined;
    const id = row.vault_id || await this.assignVaultId(accountId, row.vault_name);
    return { id, name: row.vault_name, encrypted: Number(row.encrypted) === 1 };
  }

  async createVault(accountId: string, vaultName: string, encrypted: boolean): Promise<string | "duplicate"> {
    // A clone must own a new vault. A concurrent creator must never inherit
    // the winner's id or change its encryption policy through rememberVault.
    const id = crypto.randomUUID();
    try {
      await this.sql.run(
        "INSERT INTO vault_policies (account_id, vault_name, encrypted, vault_id) VALUES (?, ?, ?, ?)",
        [accountId, vaultName, encrypted ? 1 : 0, id],
      );
      return id;
    } catch (error) {
      if (isUniqueError(error)) return "duplicate";
      throw error;
    }
  }

  async encryptionState(account: string, id: string, lock = false) {
    const row = await this.sql.get<{vault_name:string; encrypted:number; key_box:string|null; converting:Conversion|""}>(
      "SELECT vault_name, encrypted, key_box, converting FROM vault_policies WHERE account_id=? AND vault_id=?" +
      (lock && this.dialect !== "sqlite" ? " FOR UPDATE" : ""), [account,id]);
    if (!row) throw new HttpError(404,"The remote vault does not exist");
    const args = [account, row.vault_name];
    const cursor = await this.vaultCursor(account, row.vault_name);
    const counts = await this.sql.get<{total:number; plain:number}>(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN encoding='plain' THEN 1 ELSE 0 END) AS plain FROM objects WHERE account_id=? AND vault_name=?", args);
    const plain = Number(counts?.plain ?? 0);
    const sealed = Number(counts?.total ?? 0) - plain;
    const box: VaultKeyBox | null = row.key_box ? JSON.parse(row.key_box) : null;
    const hasProtectedData = sealed > 0 || !!await this.sql.get(
      "SELECT 1 FROM file_versions WHERE account_id=? AND vault_name=? AND encoding='e2ee' LIMIT 1", args) ||
      !!await this.sql.get("SELECT 1 FROM trash WHERE account_id=? AND vault_name=? AND encoding='e2ee' LIMIT 1", args);
    return { id, cursor, encrypted: !!Number(row.encrypted), conversion: row.converting, box, plain, sealed, hasProtectedData };
  }

  // Only metadata changes live inside the transaction. Clients transform each
  // revision outside it. Keep the vault private until every file is converted.
  async changeEncryption(account: string, id: string, command: EncryptionCommand) {
    return this.transaction("changeEncryption", async () => {
      const state = await this.encryptionState(account, id, true);
      if (command.cursor !== state.cursor) throw new HttpError(409,"The vault has changed. Review it again.");
      const {action, proof} = command;
      let encrypted = state.encrypted;
      let conversion = state.conversion;
      let box = state.box;
      if (action === "cancel-pending") {
        if (!encrypted || conversion || box || state.hasProtectedData) throw new HttpError(409,"Protected data cannot be reset");
        encrypted = false;
      } else {
        if (!box && action !== "finish" && command.box) box = command.box;
        if (!box || !validConversionProof(box, proof)) throw new HttpError(403,"Unlock the vault before changing encryption");
        if (action === "finish") {
          if (!conversion || (conversion === "encrypt" ? state.plain : state.sealed)) {
            throw new HttpError(409,"The conversion is incomplete");
          }
          encrypted = conversion === "encrypt";
          conversion = "";
        } else {
          if (conversion || (action === "decrypt" && !encrypted) ||
              (action === "encrypt" && encrypted && (state.box || state.hasProtectedData))) {
            throw new HttpError(409,"The encryption state has changed");
          }
          if (action === "encrypt" && !state.box && state.hasProtectedData) throw new HttpError(409,"Existing protected data needs its original key");
          conversion = (action === "encrypt" ? state.plain : state.sealed) ? action : "";
          encrypted = !!conversion || action === "encrypt";
        }
      }
      // Keep the wrapped key for older encrypted versions and trash after
      // decryption. It cannot be replaced through this endpoint.
      await this.sql.run("UPDATE vault_policies SET encrypted=?,converting=?,key_box=? WHERE account_id=? AND vault_id=?",
        [encrypted ? 1 : 0, conversion, box ? JSON.stringify(box) : null, account, id]);
      return {encrypted, conversion};
    });
  }

  private async lockVaultPolicy(account: string, name: string) {
    return this.sql.get<{encrypted:number; converting:string; key_box:string|null}>(
      "SELECT encrypted, converting, key_box FROM vault_policies WHERE account_id=? AND vault_name=?" +
      (this.dialect === "sqlite" ? "" : " FOR UPDATE"), [account,name]);
  }

  async vaultEncrypted(accountId: string, vaultName: string): Promise<boolean> {
    const row = await this.sql.get<{ encrypted: number | string }>(
      "SELECT encrypted FROM vault_policies WHERE account_id = ? AND vault_name = ?",
      [accountId, vaultName],
    );
    return Number(row?.encrypted ?? 0) === 1;
  }

  async rememberVault(accountId: string, vaultName: string, encrypted: boolean): Promise<string> {
    const row = await this.sql.get<{ encrypted: number | string; vault_id: string | null }>(
      "SELECT encrypted, vault_id FROM vault_policies WHERE account_id = ? AND vault_name = ?",
      [accountId, vaultName],
    );
    if (!row) {
      const id = crypto.randomUUID();
      try {
        await this.sql.run(
          "INSERT INTO vault_policies (account_id, vault_name, encrypted, vault_id) VALUES (?, ?, ?, ?)",
          [accountId, vaultName, encrypted ? 1 : 0, id],
        );
        return id;
      } catch (error) {
        if (!isUniqueError(error)) throw error;
        const existing = await this.findVaultByName(accountId, vaultName);
        if (!existing) throw error;
        if (encrypted) await this.sql.run("UPDATE vault_policies SET encrypted=1 WHERE account_id=? AND vault_name=? AND key_box IS NULL", [accountId,vaultName]);
        return existing.id;
      }
    }
    const id = row.vault_id || await this.assignVaultId(accountId, vaultName);
    if (encrypted && Number(row.encrypted) !== 1) {
      await this.sql.run(
        "UPDATE vault_policies SET encrypted = 1 WHERE account_id = ? AND vault_name = ? AND key_box IS NULL",
        [accountId, vaultName],
      );
    }
    return id;
  }

  private async assignVaultId(accountId: string, vaultName: string): Promise<string> {
    const id = crypto.randomUUID();
    await this.sql.run(
      "UPDATE vault_policies SET vault_id = ? WHERE account_id = ? AND vault_name = ? AND (vault_id IS NULL OR vault_id = '')",
      [id, accountId, vaultName],
    );
    const row = await this.sql.get<{ vault_id: string }>(
      "SELECT vault_id FROM vault_policies WHERE account_id = ? AND vault_name = ?",
      [accountId, vaultName],
    );
    return row?.vault_id || id;
  }

  async listRecent(accountId: string, limit: number): Promise<RecentRow[]> {
    const rows = await this.sql.all<{ vault_name: string | null; size: number | string; updated_at: number | string; encoding: string | null }>(`
      SELECT vault_name, size, updated_at, encoding
      FROM objects WHERE account_id = ?
      ORDER BY updated_at DESC
      LIMIT ?
    `, [accountId, limit]);
    return rows.map((row) => ({
      vaultName: row.vault_name ?? "",
      size: Number(row.size),
      updatedAt: Number(row.updated_at),
      encoding: row.encoding === "plain" ? "plain" : "e2ee",
    }));
  }

  async deltaHeads(account: string, vault: string, file?: string): Promise<Record<string, DeltaHead>> {
    const rows = await this.sql.all<{file_id:string; base_mac:string; edits:number; started_at:number; patch_bytes:number}>(
      `SELECT d.file_id,d.base_mac,d.edits,d.started_at,d.patch_bytes FROM live_deltas d
       JOIN objects o ON o.account_id=d.account_id AND o.file_id=d.file_id
       WHERE d.account_id=? AND o.vault_name=?${file ? " AND d.file_id=?" : ""}`, file ? [account, vault, file] : [account, vault]);
    return Object.fromEntries(rows.map(r => [r.file_id, {
      baseMac: r.base_mac, edits: Number(r.edits), startedAt: Number(r.started_at), bytes: Number(r.patch_bytes),
    }]));
  }

  async liveDelta(account: string, id: string) {
    const row = await this.sql.get<{base_mac:string; base_size:number; patch_json:string; edits:number; started_at:number}>(
      "SELECT * FROM live_deltas WHERE account_id=? AND file_id=?", [account,id]);
    return row && { baseMac: row.base_mac, baseSize: Number(row.base_size), patchCipher: JSON.parse(row.patch_json) as LiveDelta["patchCipher"],
      edits: Number(row.edits), startedAt: Number(row.started_at) };
  }

  // A displaced cumulative patch is independently replayable on its original
  // checkpoint. Archive only that patch, never a second copy of the base blob.
  // A nonempty folded_into on an unsealed patch identifies its retention owner:
  // this is historical data, not a pending delta to flush on the next compact.
  private async archiveDelta(tip: ObjectRow, active: LiveDelta) {
    const { accountId, fileId, vaultName, contentMac, encoding, mtime, size, pathCipher } = tip;
    const base = await this.sql.get<{ version_id: string }>(`
      SELECT version_id FROM file_versions
      WHERE account_id=? AND file_id=? AND vault_name=? AND content_mac=? AND encoding=? AND kind='checkpoint'
      ORDER BY tip_rev DESC LIMIT 1`, [accountId,fileId,vaultName,active.baseMac,encoding]);
    if (!base) return;
    const versionId = bytesToHex(randomBytes(32));
    const patch = JSON.stringify(active.patchCipher);
    await this.insertFileVersion({
      accountId, versionId, fileId, vaultName, pathCipher, contentMac, size, mtime,
      createdAt:tip.updatedAt, encoding, tipRev:tip.rev, syncTrigger:"auto",
      kind:"delta", baseVersionId:base.version_id, sealed:false,
      foldedInto:base.version_id, patchBytes:Buffer.byteLength(patch),
    });
    await this.putPatch(accountId, versionId, patch);
    // Bound archived patch storage independently, including patches based on a
    // manual checkpoint. Only the live patch participates in sync and compaction.
    const keep = (await this.getRetention(accountId,fileId))?.autoLimit ?? AUTO_VERSION_LIMIT_DEFAULT;
    const excess = await this.sql.all<{version_id:string}>(`
      SELECT version_id FROM file_versions WHERE account_id=? AND file_id=?
        AND kind='delta' AND sealed=0 AND folded_into<>''
      ORDER BY created_at DESC, version_id DESC LIMIT 256 OFFSET ?`, [accountId,fileId,keep]);
    for (const {version_id:id} of excess) {
      await this.deletePatch(accountId,id);
      await this.sql.run("DELETE FROM file_versions WHERE account_id=? AND version_id=?", [accountId,id]);
    }
  }

  private async clearDelta(account: string, id: string) {
    await this.sql.run("DELETE FROM live_deltas WHERE account_id=? AND file_id=?", [account,id]);
  }

  async putObjectRevision(
    row: Omit<ObjectRow, "rev" | "updatedAt">,
    parentRev: number | null,
    writeBlob: () => Promise<void>,
    renamed = false,
    recordVersion?: (row: ObjectRow) => Promise<HistoryWriteResult>,
    options: {
      delta?: LiveDelta & { parentMac: string; bytes: number; policy: SyncPolicy };
      compact?: boolean;
      expectedMac?: string;
      atomicHistory?: boolean;
      conversionProof?: string;
    } = {},
  ): Promise<PutRevisionResult> {
    const { delta, compact, expectedMac } = options;
    let historyRow: ObjectRow | null = null;
    const saveHistory = async (tip: ObjectRow) => {
      if (recordVersion && options.atomicHistory) return recordVersion(tip);
      if (recordVersion) historyRow = tip;
      return noHistory();
    };
    try {
      const result: PutRevisionResult = await this.transaction("putObjectRevision", async (): Promise<PutRevisionResult> => {
        const policy = await this.lockVaultPolicy(row.accountId,row.vaultName);
        const existing = await this.lockTip(row.accountId, row.fileId);
        if (existing && existing.vaultName !== row.vaultName) throw new HttpError(404, "File not found");
        if (policy?.converting) {
          const target = policy.converting === "encrypt" ? "e2ee" : "plain";
          if (!policy.key_box || !validConversionProof(JSON.parse(policy.key_box),options.conversionProof) ||
              delta || renamed || !existing || existing.rev !== parentRev || existing.encoding === target ||
              row.encoding !== target || existing.size !== row.size || row.mtime !== existing.mtime) {
            throw new HttpError(409,"Only the pending vault conversion may update these revisions");
          }
        } else if (options.conversionProof || (row.encoding === "plain" && Number(policy?.encrypted)) ||
            (policy?.key_box && !Number(policy.encrypted) && row.encoding === "e2ee")) {
          throw new HttpError(409,"The vault encryption mode changed");
        }
        const room = await this.vaultRoom(row.accountId, row.vaultName, row.fileId, row.size);
        if (room) throw new HttpError(413, room);
        if (existing && expectedMac && (existing.contentMac !== expectedMac || existing.rev !== parentRev ||
            existing.vaultName !== row.vaultName)) {
          return { status: "conflict", reason: "parent_rev", current: existing };
        }
        const active = existing ? await this.liveDelta(row.accountId, row.fileId) : undefined;
        if (delta) {
          if (!existing || existing.rev !== parentRev || existing.contentMac !== delta.parentMac ||
              existing.vaultName !== row.vaultName || existing.encoding !== row.encoding ||
              (existing.pathMac && existing.pathMac !== row.pathMac) ||
              (active?.baseMac ?? existing.contentMac) !== delta.baseMac) {
            return { status: "conflict", reason: existing ? "parent_rev" : "deleted", current: existing ?? null };
          }
          const policy = delta.policy;
          if (delta.bytes >= policy.deltaBytes || (active?.edits ?? 0) + 1 >= policy.deltaEdits ||
              (active && Date.now() - active.startedAt >= policy.deltaAgeMs) ||
              Math.max(existing.size, row.size) > policy.snapshotBytes) throw new HttpError(428, "Full upload required");
          if (delta.patchCipher.v === 0) {
            try {
              validatePatch(Buffer.from(delta.patchCipher.raw, "base64"), active?.baseSize ?? existing.size, row.size);
            } catch {
              throw new HttpError(400, "Invalid patch instructions");
            }
          }
        }
        if (!(compact && active) && existing && existing.contentMac === row.contentMac && existing.encoding === row.encoding) {
          const samePath = existing.vaultName === row.vaultName
            && existing.pathMac !== ""
            && existing.pathMac === row.pathMac;
          const backfill = !renamed && existing.vaultName === row.vaultName
            && (existing.pathMac === "" || existing.pathMac === row.pathMac);
          if (samePath || backfill) {
            if (existing.pathMac === "" && row.pathMac) {
              await this.sql.run(
                "UPDATE objects SET path_cipher = ?, path_mac = ? WHERE account_id = ? AND file_id = ?",
                [row.pathCipher, row.pathMac, row.accountId, row.fileId],
              );
            }
            return { status: "unchanged", row: existing, history: noHistory() };
          }
          if (parentRev === null || parentRev !== existing.rev) {
            return { status: "conflict", reason: "parent_rev", current: existing };
          }
          const moved: ObjectRow = {
            ...existing,
            vaultName: row.vaultName,
            pathCipher: row.pathCipher,
            pathMac: row.pathMac,
            mtime: row.mtime,
            rev: existing.rev + 1,
            updatedAt: Date.now(),
          };
          const changed = await this.sql.run(`
            UPDATE objects
            SET vault_name = ?, path_cipher = ?, path_mac = ?, mtime = ?, updated_at = ?, rev = ?
            WHERE account_id = ? AND file_id = ? AND rev = ?
          `, [
            moved.vaultName,
            moved.pathCipher,
            moved.pathMac,
            moved.mtime,
            moved.updatedAt,
            moved.rev,
            moved.accountId,
            moved.fileId,
            parentRev,
          ]);
          if (changed === 0) {
            const current = await this.findObject(row.accountId, row.fileId);
            return { status: "conflict", reason: current ? "parent_rev" : "deleted", current: current ?? null };
          }
          await this.appendChange(moved, "upsert");
          // The blob is still the base while a cumulative patch is active.
          // Copying the base as a full version of the tip would corrupt history.
          if (active) return { status:"updated", row:moved, history:noHistory() };
          return { status: "updated", row: moved, history: await saveHistory(moved) };
        }
        if (!existing) {
          if (parentRev !== null) {
            return { status: "conflict", reason: "deleted", current: null };
          }
          const created: ObjectRow = { ...row, rev: 1, updatedAt: Date.now() };
          await this.clearDelta(row.accountId, row.fileId);
          await this.sql.run("DELETE FROM trash WHERE account_id=? AND file_id=?", [row.accountId, row.fileId]);
          await this.deleteObjectHash(row.accountId, row.fileId);
          await this.insertObject(created);
          await this.appendChange(created, "upsert");
          await writeBlob();
          return { status: "created", row: created, history: await saveHistory(created) };
        }
        if (parentRev === null || parentRev !== existing.rev) {
          return { status: "conflict", reason: "parent_rev", current: existing };
        }
        const updated: ObjectRow = { ...row, rev: existing.rev + 1, updatedAt: Date.now() };
        const changed = await this.sql.run(`
          UPDATE objects
          SET vault_name = ?, path_cipher = ?, path_mac = ?, content_mac = ?, size = ?, mtime = ?, updated_at = ?, encoding = ?, rev = ?
          WHERE account_id = ? AND file_id = ? AND rev = ?
        `, [
          updated.vaultName,
          updated.pathCipher,
          updated.pathMac,
          updated.contentMac,
          updated.size,
          updated.mtime,
          updated.updatedAt,
          updated.encoding,
          updated.rev,
          updated.accountId,
          updated.fileId,
          parentRev,
        ]);
        if (changed === 0) {
          const current = await this.findObject(row.accountId, row.fileId);
          return { status: "conflict", reason: current ? "parent_rev" : "deleted", current: current ?? null };
        }
        await this.appendChange(updated, "upsert");
        if (active && existing.contentMac !== updated.contentMac) await this.archiveDelta(existing, active);
        await this.clearDelta(row.accountId, row.fileId);
        if (delta) {
          await this.sql.run(`INSERT INTO live_deltas
            (account_id,file_id,base_mac,base_size,patch_json,edits,started_at,patch_bytes) VALUES (?,?,?,?,?,?,?,?)`,
            [row.accountId,row.fileId,delta.baseMac,active?.baseSize ?? existing.size,JSON.stringify(delta.patchCipher),
             (active?.edits ?? 0) + 1,active?.startedAt ?? updated.updatedAt,delta.bytes]);
        } else {
          await this.deleteObjectHash(row.accountId, row.fileId);
          await writeBlob();
        }
        return { status: "updated", row: updated, history: await saveHistory(updated) };
      });
      if (recordVersion && historyRow && (result.status === "created" || result.status === "updated")) {
        try {
          result.history = await recordVersion(historyRow);
        } catch (error) {
          console.error("Failed to record file history", error);
        }
      }
      return result;
    } catch (error) {
      if (isUniqueError(error)) {
        const current = await this.findObject(row.accountId, row.fileId);
        if (current) return { status: "conflict", reason: "parent_rev", current };
      }
      throw error;
    }
  }

  private async insertObject(row: ObjectRow): Promise<void> {
    await this.sql.run(`
      INSERT INTO objects (account_id, file_id, vault_name, path_cipher, content_mac, size, mtime, updated_at, encoding, rev, path_mac)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [row.accountId, row.fileId, row.vaultName, row.pathCipher, row.contentMac, row.size, row.mtime, row.updatedAt, row.encoding, row.rev, row.pathMac]);
  }

  async deleteObjects(accountId: string, fileIds: string[], vaultName: string, expected?: Record<string, number>,
    guard?: { policy?: SyncPolicy; confirmed: boolean; empty: boolean }): Promise<string[]> {
    const removed: string[] = [];
    await this.transaction("deleteObjects", async () => {
      const policy = await this.lockVaultPolicy(accountId,vaultName);
      if (policy?.converting) throw new HttpError(409,"A vault conversion is in progress");
      if (guard && fileIds.length) {
        const row = await this.sql.get<{n:number}>("SELECT COUNT(*) AS n FROM objects WHERE account_id=? AND vault_name=?", [accountId, vaultName]);
        if ((guard.empty || bulkDelete(fileIds.length, Number(row?.n ?? 0), guard.policy)) &&
            (!guard.confirmed || !expected || !fileIds.every(id => Number.isSafeInteger(expected[id])))) {
          throw new HttpError(409, "Deletion paused. Review the file list and confirm against current revisions.");
        }
      }
      for (const fileId of [...fileIds].sort()) {
        const row = await this.lockTip(accountId, fileId);
        if (expected && (!row || row.vaultName !== vaultName || expected[fileId] !== row.rev)) {
          throw new HttpError(409, "Remote changed before deletion");
        }
        if (!row || row.vaultName !== vaultName) continue;
        await this.moveToTrash(row);
        await this.appendChange(row, "delete");
        await this.sql.run("DELETE FROM objects WHERE account_id = ? AND file_id = ?", [accountId, fileId]);
        removed.push(fileId);
      }
    });
    return removed;
  }

  async deleteUnnamed(accountId: string): Promise<string[]> {
    const rows = await this.listObjects(accountId, "");
    const removed: string[] = [];
    await this.transaction("deleteUnnamed", async () => {
      for (const row of rows) {
        await this.moveToTrash(row);
        await this.appendChange(row, "delete");
        await this.sql.run("DELETE FROM objects WHERE account_id = ? AND file_id = ?", [accountId, row.fileId]);
        removed.push(row.fileId);
      }
    });
    return removed;
  }

  async saveOauthState(state: string, nonce: string, codeVerifier: string, deviceCode: string, expiresAt: number): Promise<void> {
    await this.sql.run("DELETE FROM oauth_states WHERE expires_at <= ?", [Date.now()]);
    await this.sql.run(
      "INSERT INTO oauth_states (state, nonce, code_verifier, device_code, expires_at) VALUES (?, ?, ?, ?, ?)",
      [state, nonce, codeVerifier, deviceCode, expiresAt],
    );
  }

  async takeOauthState(state: string): Promise<{ nonce: string; codeVerifier: string; deviceCode: string } | undefined> {
    const row = await this.sql.get<{ nonce: string; code_verifier: string; device_code: string; expires_at: number | string }>(
      "SELECT nonce, code_verifier, device_code, expires_at FROM oauth_states WHERE state = ?",
      [state],
    );
    if (!row) return undefined;
    if (!(await this.sql.run("DELETE FROM oauth_states WHERE state = ?", [state]))) return undefined;
    if (Number(row.expires_at) <= Date.now()) return undefined;
    return { nonce: row.nonce, codeVerifier: row.code_verifier, deviceCode: row.device_code };
  }

  async putBlob(accountId: string, fileId: string, content: string): Promise<void> {
    const existing = await this.sql.get<{ file_id: string }>(
      "SELECT file_id FROM blobs WHERE account_id = ? AND file_id = ?",
      [accountId, fileId],
    );
    if (existing) {
      await this.sql.run("UPDATE blobs SET content = ? WHERE account_id = ? AND file_id = ?", [content, accountId, fileId]);
      return;
    }
    await this.sql.run("INSERT INTO blobs (account_id, file_id, content) VALUES (?, ?, ?)", [accountId, fileId, content]);
  }

  async listBlobs(): Promise<{ accountId: string; fileId: string; content: string }[]> {
    const rows = await this.sql.all<{ account_id: string; file_id: string; content: string | Buffer }>(
      "SELECT account_id, file_id, content FROM blobs",
    );
    return rows.map((row) => ({
      accountId: row.account_id,
      fileId: row.file_id,
      content: typeof row.content === "string" ? row.content : Buffer.from(row.content).toString("utf8"),
    }));
  }

  async getBlob(accountId: string, fileId: string): Promise<string | undefined> {
    const row = await this.sql.get<{ content: string | Buffer }>(
      "SELECT content FROM blobs WHERE account_id = ? AND file_id = ?",
      [accountId, fileId],
    );
    if (!row) return undefined;
    return typeof row.content === "string" ? row.content : Buffer.from(row.content).toString("utf8");
  }

  async deleteVault(accountId: string, vaultId: string): Promise<{ fileIds: string[]; versionIds: string[] } | undefined> {
    const vault = await this.findVaultById(accountId, vaultId);
    if (!vault) return undefined;
    const files = await this.listObjects(accountId, vault.name);
    const trashed = await this.sql.all<{ file_id: string }>(
      "SELECT file_id FROM trash WHERE account_id = ? AND vault_name = ?",
      [accountId, vault.name],
    );
    const versionRows = await this.sql.all<{ version_id: string; file_id: string }>(
      "SELECT version_id, file_id FROM file_versions WHERE account_id = ? AND vault_name = ?",
      [accountId, vault.name],
    );
    const versionIds = versionRows.map((row) => row.version_id);
    const retentionIds = new Set<string>([
      ...files.map((file) => file.fileId),
      ...trashed.map((row) => row.file_id),
      ...versionRows.map((row) => row.file_id),
    ]);
    await this.transaction("deleteVault", async () => {
      await this.enqueueBlobCleanup(accountId,"file",[...files.map(f => f.fileId), ...trashed.map(t => t.file_id)]);
      await this.enqueueBlobCleanup(accountId,"version",versionIds);
      for (const fileId of retentionIds) {
        await this.clearDelta(accountId, fileId);
        await this.sql.run("DELETE FROM file_retention WHERE account_id = ? AND file_id = ?", [accountId, fileId]);
      }
      for (const versionId of versionIds) await this.deletePatch(accountId, versionId);
      await this.sql.run("DELETE FROM file_versions WHERE account_id = ? AND vault_name = ?", [accountId, vault.name]);
      await this.sql.run("DELETE FROM objects WHERE account_id = ? AND vault_name = ?", [accountId, vault.name]);
      await this.sql.run("DELETE FROM changes WHERE account_id = ? AND vault_name = ?", [accountId, vault.name]);
      await this.sql.run("DELETE FROM vault_cursors WHERE account_id = ? AND vault_name = ?", [accountId, vault.name]);
      await this.sql.run("DELETE FROM vault_policies WHERE account_id = ? AND vault_id = ?", [accountId, vaultId]);
      await this.sql.run("DELETE FROM trash WHERE account_id = ? AND vault_name = ?", [accountId, vault.name]);
    });
    return {
      fileIds: [...files.map((file) => file.fileId), ...trashed.map((row) => row.file_id)],
      versionIds,
    };
  }

  async deleteBlob(accountId: string, fileId: string): Promise<void> {
    await this.sql.run("DELETE FROM blobs WHERE account_id = ? AND file_id = ?", [accountId, fileId]);
  }

  async putVersionBlob(accountId: string, versionId: string, content: string): Promise<void> {
    const existing = await this.sql.get<{ version_id: string }>(
      "SELECT version_id FROM version_blobs WHERE account_id = ? AND version_id = ?",
      [accountId, versionId],
    );
    if (existing) {
      await this.sql.run(
        "UPDATE version_blobs SET content = ? WHERE account_id = ? AND version_id = ?",
        [content, accountId, versionId],
      );
      return;
    }
    await this.sql.run(
      "INSERT INTO version_blobs (account_id, version_id, content) VALUES (?, ?, ?)",
      [accountId, versionId, content],
    );
  }

  async checkpointKeys(includeRemote: boolean): Promise<{ account_id:string; version_id:string }[]> {
    // Only identifiers, never load a vault's history bodies into RAM at once.
    return this.sql.all("SELECT account_id, version_id FROM version_blobs" +
      (includeRemote ? " UNION SELECT account_id, version_id FROM file_versions WHERE kind='checkpoint'" : ""));
  }

  async getVersionBlob(accountId: string, versionId: string): Promise<string | undefined> {
    const row = await this.sql.get<{ content: string | Buffer }>(
      "SELECT content FROM version_blobs WHERE account_id = ? AND version_id = ?",
      [accountId, versionId],
    );
    if (!row) return undefined;
    return typeof row.content === "string" ? row.content : Buffer.from(row.content).toString("utf8");
  }

  async deleteVersionBlob(accountId: string, versionId: string): Promise<void> {
    await this.sql.run("DELETE FROM version_blobs WHERE account_id = ? AND version_id = ?", [accountId, versionId]);
  }

  async getRetention(accountId: string, fileId: string): Promise<RetentionRow | undefined> {
    const row = await this.sql.get<{ auto_limit: number | string; manual_limit: number | string | null }>(
      "SELECT auto_limit, manual_limit FROM file_retention WHERE account_id = ? AND file_id = ?",
      [accountId, fileId],
    );
    if (!row) return undefined;
    const manual = row.manual_limit === null || row.manual_limit === undefined ? null : Number(row.manual_limit);
    return {
      autoLimit: Number(row.auto_limit),
      manualLimit: manual !== null && Number.isFinite(manual) ? manual : null,
    };
  }

  async saveRetention(
    accountId: string,
    fileId: string,
    autoLimit: number,
    manualLimit: number | null | undefined,
  ): Promise<RetentionRow> {
    const existing = await this.getRetention(accountId, fileId);
    const manual = manualLimit === undefined ? (existing?.manualLimit ?? null) : manualLimit;
    if (!existing) {
      await this.sql.run(
        "INSERT INTO file_retention (account_id, file_id, auto_limit, manual_limit) VALUES (?, ?, ?, ?)",
        [accountId, fileId, autoLimit, manual],
      );
    } else {
      await this.sql.run(
        "UPDATE file_retention SET auto_limit = ?, manual_limit = ? WHERE account_id = ? AND file_id = ?",
        [autoLimit, manual, accountId, fileId],
      );
    }
    return { autoLimit, manualLimit: manual };
  }

  async insertFileVersion(row: FileVersionRow): Promise<FileVersionRow> {
    const createdAt = await this.nextVersionTime(row.accountId, row.fileId, row.createdAt);
    const stored = { ...row, createdAt };
    await this.sql.run(`
      INSERT INTO file_versions (
        account_id, version_id, file_id, vault_name, path_cipher, content_mac,
        size, mtime, created_at, encoding, tip_rev, sync_trigger,
        kind, base_version_id, sealed, folded_into, patch_bytes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      stored.accountId,
      stored.versionId,
      stored.fileId,
      stored.vaultName,
      stored.pathCipher,
      stored.contentMac,
      stored.size,
      stored.mtime,
      stored.createdAt,
      stored.encoding,
      stored.tipRev,
      stored.syncTrigger,
      stored.kind,
      stored.baseVersionId,
      stored.sealed ? 1 : 0,
      stored.foldedInto,
      stored.patchBytes,
    ]);
    return stored;
  }

  async findFileVersion(accountId: string, versionId: string): Promise<FileVersionRow | undefined> {
    const row = await this.sql.get<VersionSqlRow>(`
      SELECT ${VERSION_COLUMNS}
      FROM file_versions WHERE account_id = ? AND version_id = ?
    `, [accountId, versionId]);
    return row ? mapVersion(row) : undefined;
  }

  async listFileVersions(accountId: string, fileId: string, vaultName: string, limit: number): Promise<FileVersionRow[]> {
    const rows = await this.sql.all<VersionSqlRow>(`
      SELECT ${VERSION_COLUMNS}
      FROM file_versions
      WHERE account_id = ? AND file_id = ? AND vault_name = ?
      ORDER BY created_at DESC, version_id DESC
      LIMIT ?
    `, [accountId, fileId, vaultName, limit]);
    return rows.map(mapVersion);
  }

  // Find the requested snapshot even when it is outside the latest history page.
  async historyForContent(accountId:string, fileId:string, vault:string, mac:string, encoding:Encoding) {
    const target = await this.sql.get<VersionSqlRow>(`
      SELECT ${VERSION_COLUMNS} FROM file_versions
      WHERE account_id=? AND file_id=? AND vault_name=? AND content_mac=? AND encoding=? AND sealed=0
      ORDER BY tip_rev DESC LIMIT 1`, [accountId,fileId,vault,mac,encoding]);
    if (!target) return [];
    const chain = [mapVersion(target)];
    while (chain.at(-1)!.kind === "delta") {
      const previous = chain.at(-1)!.baseVersionId;
      if (!previous || chain.length >= 256 || chain.some(item => item.versionId === previous)) return [];
      const base = await this.findFileVersion(accountId,previous);
      if (!base || base.fileId !== fileId || base.vaultName !== vault || base.encoding !== encoding || base.sealed) return [];
      chain.push(base);
    }
    return chain;
  }

  async latestFileVersion(accountId: string, fileId: string): Promise<FileVersionRow | undefined> {
    const row = await this.sql.get<VersionSqlRow>(`
      SELECT ${VERSION_COLUMNS}
      FROM file_versions
      WHERE account_id = ? AND file_id = ?
      ORDER BY created_at DESC, version_id DESC
      LIMIT 1
    `, [accountId, fileId]);
    return row ? mapVersion(row) : undefined;
  }

  async hasCheckpoint(accountId: string, fileId: string): Promise<boolean> {
    const row = await this.sql.get<{ version_id: string }>(`
      SELECT version_id FROM file_versions
      WHERE account_id = ? AND file_id = ? AND kind <> 'delta'
      LIMIT 1
    `, [accountId, fileId]);
    return Boolean(row);
  }

  async putPatch(accountId: string, versionId: string, content: string): Promise<void> {
    const existing = await this.sql.get<{ version_id: string }>(
      "SELECT version_id FROM version_patches WHERE account_id = ? AND version_id = ?",
      [accountId, versionId],
    );
    if (existing) {
      await this.sql.run(
        "UPDATE version_patches SET content = ? WHERE account_id = ? AND version_id = ?",
        [content, accountId, versionId],
      );
      return;
    }
    await this.sql.run(
      "INSERT INTO version_patches (account_id, version_id, content) VALUES (?, ?, ?)",
      [accountId, versionId, content],
    );
  }

  async getPatch(accountId: string, versionId: string): Promise<string | undefined> {
    const row = await this.sql.get<{ content: string | Buffer }>(
      "SELECT content FROM version_patches WHERE account_id = ? AND version_id = ?",
      [accountId, versionId],
    );
    if (!row) return undefined;
    return typeof row.content === "string" ? row.content : Buffer.from(row.content).toString("utf8");
  }

  async deletePatch(accountId: string, versionId: string): Promise<void> {
    await this.sql.run("DELETE FROM version_patches WHERE account_id = ? AND version_id = ?", [accountId, versionId]);
  }

  async listPendingDeltaStats(accountId: string, fileId: string): Promise<{ size: number; patchBytes: number; createdAt: number }[]> {
    const rows = await this.sql.all<{ size: number | string; patch_bytes: number | string | null; created_at: number | string }>(`
      SELECT size, patch_bytes, created_at FROM file_versions
      WHERE account_id = ? AND file_id = ? AND kind = 'delta' AND sealed = 0 AND folded_into = ''
    `, [accountId, fileId]);
    return rows.map((row) => ({
      size: Number(row.size),
      patchBytes: Number(row.patch_bytes ?? 0),
      createdAt: Number(row.created_at),
    }));
  }

  async listUnsealedDeltas(accountId: string, vaultName: string): Promise<{ fileId: string; size: number; patchBytes: number; createdAt: number }[]> {
    const rows = await this.sql.all<{ file_id: string; size: number | string; patch_bytes: number | string | null; created_at: number | string }>(`
      SELECT file_id, size, patch_bytes, created_at FROM file_versions
      WHERE account_id = ? AND vault_name = ? AND kind = 'delta' AND sealed = 0 AND folded_into = ''
    `, [accountId, vaultName]);
    return rows.map((row) => ({
      fileId: row.file_id,
      size: Number(row.size),
      patchBytes: Number(row.patch_bytes ?? 0),
      createdAt: Number(row.created_at),
    }));
  }

  /**
   * Fold open deltas into a checkpoint and delete their patch bodies.
   * Deltas for a newer tip stay open so a checkpoint of an older revision cannot
   * erase the patches needed to rebuild later edits.
   */
  async sealPendingDeltas(accountId: string, fileId: string, checkpointId: string, tipRev: number): Promise<void> {
    const rows = await this.sql.all<{ version_id: string }>(`
      SELECT version_id FROM file_versions
      WHERE account_id = ? AND file_id = ? AND kind = 'delta' AND sealed = 0 AND folded_into = '' AND tip_rev <= ?
    `, [accountId, fileId, tipRev]);
    if (rows.length === 0) return;
    await this.sql.run(`
      UPDATE file_versions SET sealed = 1, folded_into = ?
      WHERE account_id = ? AND file_id = ? AND kind = 'delta' AND sealed = 0 AND folded_into = '' AND tip_rev <= ?
    `, [checkpointId, accountId, fileId, tipRev]);
    for (const row of rows) await this.deletePatch(accountId, row.version_id);
  }

  async dropExcessHistory(accountId: string, fileId: string, autoLimit: number): Promise<string[]> {
    const rows = await this.sql.all<{
      version_id: string;
      created_at: number | string;
      sync_trigger: string | null;
      kind: string | null;
      sealed: number | string | null;
      folded_into: string | null;
    }>(`
      SELECT version_id, created_at, sync_trigger, kind, sealed, folded_into
      FROM file_versions WHERE account_id = ? AND file_id = ?
    `, [accountId, fileId]);
    const drop = historyVersionsToDrop(rows.map((row) => ({
      versionId: row.version_id,
      createdAt: Number(row.created_at),
      syncTrigger: syncTriggerOf(row.sync_trigger),
      kind: row.kind === "delta" ? "delta" as const : "checkpoint" as const,
      sealed: Number(row.sealed) === 1,
      foldedInto: row.folded_into ?? "",
    })), autoLimit);
    const expired = new Set(drop);
    for (const row of rows) {
      if (row.kind === "delta" && row.folded_into && expired.has(row.folded_into) && !expired.has(row.version_id)) {
        drop.push(row.version_id);
      }
    }
    for (const versionId of drop) {
      await this.deletePatch(accountId, versionId);
      await this.sql.run(
        "DELETE FROM file_versions WHERE account_id = ? AND version_id = ?",
        [accountId, versionId],
      );
    }
    return drop;
  }

  async setVersionCreatedAt(versionId: string, createdAt: number): Promise<void> {
    await this.sql.run("UPDATE file_versions SET created_at = ? WHERE version_id = ?", [createdAt, versionId]);
  }

  async finishCheckpoint(row: FileVersionRow, autoLimit: number): Promise<HistoryWriteResult> {
    return this.transaction("finishCheckpoint", async () => {
      const tip = await this.lockTip(row.accountId, row.fileId);
      if (!tip || tip.rev !== row.tipRev || tip.contentMac !== row.contentMac || tip.encoding !== row.encoding) {
        throw new TipMovedError(tip ?? null);
      }
      const latest = await this.latestFileVersion(row.accountId, row.fileId);
      if (latest && latest.kind === "checkpoint" && latest.tipRev === row.tipRev && latest.contentMac === row.contentMac) {
        await this.sealPendingDeltas(row.accountId, row.fileId, latest.versionId, latest.tipRev);
        const flush = evaluateFlush(await this.listPendingDeltaStats(row.accountId, row.fileId), Date.now());
        return { droppedVersionIds: [], versionId: latest.versionId, historyKind: "checkpoint", flush };
      }
      const stored = await this.insertFileVersion({
        ...row,
        baseVersionId: latest?.versionId ?? row.baseVersionId,
      });
      await this.sealPendingDeltas(row.accountId, row.fileId, stored.versionId, stored.tipRev);
      const droppedVersionIds = await this.dropExcessHistory(row.accountId, row.fileId, autoLimit);
      const flush = evaluateFlush(await this.listPendingDeltaStats(row.accountId, row.fileId), Date.now());
      return { droppedVersionIds, versionId: stored.versionId, historyKind: "checkpoint", flush };
    });
  }

  private async beginWrite(): Promise<void> {
    if (this.sql.dialect === "sqlite") await this.sql.exec("BEGIN IMMEDIATE");
    else await this.sql.exec("BEGIN");
  }

  /** Read the tip and, on Postgres and MySQL, hold a row lock until commit. */
  private async lockTip(accountId: string, fileId: string): Promise<ObjectRow | undefined> {
    if (this.sql.dialect === "sqlite") return this.findObject(accountId, fileId);
    const row = await this.sql.get<ObjectSqlRow>(`
      SELECT ${OBJECT_COLUMNS} FROM objects WHERE account_id = ? AND file_id = ? FOR UPDATE
    `, [accountId, fileId]);
    return row ? mapObject(row) : undefined;
  }

  async deletePlaintextVersions(accountId: string, vaultName: string): Promise<string[]> {
    const rows = await this.sql.all<{ version_id: string }>(`
      SELECT version_id FROM file_versions
      WHERE account_id = ? AND vault_name = ? AND encoding = 'plain'
    `, [accountId, vaultName]);
    const ids = rows.map((row) => row.version_id);
    await this.transaction("deletePlaintextVersions", async () => {
      await this.sql.run("UPDATE changes SET event_path=NULL WHERE account_id=? AND vault_name=? AND encoding='plain'", [accountId,vaultName]);
      for (const versionId of ids) {
        await this.deletePatch(accountId, versionId);
        await this.sql.run(
          "DELETE FROM file_versions WHERE account_id = ? AND version_id = ?",
          [accountId, versionId],
        );
      }
    });
    return ids;
  }

  private async nextVersionTime(accountId: string, fileId: string, candidate: number): Promise<number> {
    const row = await this.sql.get<{ max_at: number | string | null }>(
      "SELECT MAX(created_at) AS max_at FROM file_versions WHERE account_id = ? AND file_id = ?",
      [accountId, fileId],
    );
    const max = Number(row?.max_at ?? 0);
    const base = Number.isFinite(candidate) ? candidate : Date.now();
    return Math.max(base, max + 1);
  }

  async putUploadGrant(accountId: string, fileId: string, bytes: number, kind: "server" | "inline" | "r2" | "r2-direct", expiresAt: number, sha256 = ""): Promise<string> {
    const uploadId = createHash("sha256").update(crypto.randomUUID()).digest("hex");
    await this.enqueueBlobCleanup(accountId,"upload",[uploadId],Math.max(0,expiresAt - Date.now()) + 3600000);
    const update = this.dialect === "mysql"
      ? "ON DUPLICATE KEY UPDATE bytes=VALUES(bytes),kind=VALUES(kind),expires_at=VALUES(expires_at),sha256=VALUES(sha256),upload_id=VALUES(upload_id)"
      : "ON CONFLICT(account_id,file_id) DO UPDATE SET bytes=excluded.bytes,kind=excluded.kind,expires_at=excluded.expires_at,sha256=excluded.sha256,upload_id=excluded.upload_id";
    await this.sql.run(`INSERT INTO upload_grants(account_id,file_id,bytes,kind,expires_at,sha256,upload_id)
      VALUES (?,?,?,?,?,?,?) ${update}`, [accountId,fileId,bytes,kind,expiresAt,sha256,uploadId]);
    return uploadId;
  }

  async consumeGrant(account: string, file: string, upload: string) {
    return this.sql.run("DELETE FROM upload_grants WHERE account_id=? AND file_id=? AND upload_id=?", [account,file,upload]);
  }

  async getUploadGrant(accountId: string, fileId: string): Promise<{ uploadId: string; bytes: number; kind: "server" | "inline" | "r2" | "r2-direct"; expiresAt: number; sha256: string } | undefined> {
    const row = await this.sql.get<{ upload_id: string; bytes: number | string; kind: string; expires_at: number | string; sha256: string | null }>(
      "SELECT upload_id, bytes, kind, expires_at, sha256 FROM upload_grants WHERE account_id = ? AND file_id = ?",
      [accountId, fileId],
    );
    if (!row || (row.kind !== "server" && row.kind !== "inline" && row.kind !== "r2" && row.kind !== "r2-direct")) return undefined;
    return { uploadId: row.upload_id, bytes: Number(row.bytes), kind: row.kind, expiresAt: Number(row.expires_at), sha256: row.sha256 ?? "" };
  }

  async deleteUploadGrant(accountId: string, fileId: string): Promise<void> {
    await this.sql.run("DELETE FROM upload_grants WHERE account_id = ? AND file_id = ?", [accountId, fileId]);
  }

  async putUploadBody(accountId: string, fileId: string, content: string): Promise<void> {
    const existing = await this.sql.get<{ file_id: string }>(
      "SELECT file_id FROM upload_bodies WHERE account_id = ? AND file_id = ?",
      [accountId, fileId],
    );
    if (existing) {
      await this.sql.run(
        "UPDATE upload_bodies SET content = ? WHERE account_id = ? AND file_id = ?",
        [content, accountId, fileId],
      );
      return;
    }
    await this.sql.run(
      "INSERT INTO upload_bodies (account_id, file_id, content) VALUES (?, ?, ?)",
      [accountId, fileId, content],
    );
  }

  async getUploadBody(accountId: string, fileId: string): Promise<string | undefined> {
    const row = await this.sql.get<{ content: string | Buffer }>(
      "SELECT content FROM upload_bodies WHERE account_id = ? AND file_id = ?",
      [accountId, fileId],
    );
    if (!row) return undefined;
    return typeof row.content === "string" ? row.content : Buffer.from(row.content).toString("utf8");
  }

  async deleteUploadBody(accountId: string, fileId: string): Promise<void> {
    await this.sql.run("DELETE FROM upload_bodies WHERE account_id = ? AND file_id = ?", [accountId, fileId]);
  }

  private async appendChange(row: ObjectRow, op: "upsert" | "delete"): Promise<void> {
    const seq = await this.bumpCursor(row.accountId, row.vaultName);
    await this.sql.run(`
      INSERT INTO changes (
        account_id, vault_name, seq, op, file_id, rev, content_mac, size, mtime, updated_at, encoding, event_at, event_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      row.accountId,
      row.vaultName,
      seq,
      op,
      row.fileId,
      row.rev,
      row.contentMac,
      row.size,
      row.mtime,
      row.updatedAt,
      row.encoding,
      Date.now(),
      op === "upsert" ? row.pathCipher : null,
    ]);
  }

  private async bumpCursor(accountId: string, vaultName: string): Promise<number> {
    if (this.sql.dialect === "mysql") {
      await this.sql.run(`
        INSERT INTO vault_cursors (account_id, vault_name, seq) VALUES (?, ?, 1)
        ON DUPLICATE KEY UPDATE seq = seq + 1
      `, [accountId, vaultName]);
    } else {
      await this.sql.run(`
        INSERT INTO vault_cursors (account_id, vault_name, seq) VALUES (?, ?, 1)
        ON CONFLICT(account_id, vault_name) DO UPDATE SET seq = vault_cursors.seq + 1
      `, [accountId, vaultName]);
    }
    const row = await this.sql.get<{ seq: number | string }>(
      "SELECT seq FROM vault_cursors WHERE account_id = ? AND vault_name = ?",
      [accountId, vaultName],
    );
    return Number(row?.seq ?? 1);
  }

  private async moveToTrash(row: ObjectRow): Promise<void> {
    const hash = await this.getObjectHash(row.accountId, row.fileId);
    await this.sql.run("DELETE FROM trash WHERE account_id = ? AND file_id = ?", [row.accountId, row.fileId]);
    await this.sql.run(`
      INSERT INTO trash (account_id, file_id, vault_name, path_cipher, content_mac, size, mtime, encoding, rev, sha256, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [row.accountId, row.fileId, row.vaultName, row.pathCipher, row.contentMac, row.size, row.mtime, row.encoding, row.rev, hash, Date.now()]);
  }

  async listTrash(accountId: string, vaultName: string): Promise<{ fileId: string; pathCipher: string; size: number; deletedAt: number; rev: number }[]> {
    const rows = await this.sql.all<{ file_id: string; path_cipher: string; size: number | string; deleted_at: number | string; rev: number | string }>(
      "SELECT file_id, path_cipher, size, deleted_at, rev FROM trash WHERE account_id = ? AND vault_name = ? ORDER BY deleted_at DESC",
      [accountId, vaultName],
    );
    return rows.map((row) => ({
      fileId: row.file_id,
      pathCipher: row.path_cipher,
      size: Number(row.size),
      deletedAt: Number(row.deleted_at),
      rev: Number(row.rev),
    }));
  }

  async restoreTrash(accountId: string, fileId: string, vaultName: string): Promise<ObjectRow | undefined> {
    const row = await this.sql.get<{
      vault_name: string;
      path_cipher: string;
      content_mac: string;
      size: number | string;
      mtime: number | string;
      encoding: string;
      rev: number | string;
      sha256: string | null;
    }>(
      "SELECT vault_name, path_cipher, content_mac, size, mtime, encoding, rev, sha256 FROM trash WHERE account_id = ? AND file_id = ?",
      [accountId, fileId],
    );
    if (!row || row.vault_name !== vaultName) return undefined;
    if (await this.findObject(accountId, fileId)) return undefined;
    const restored: ObjectRow = {
      accountId,
      fileId,
      vaultName,
      pathCipher: row.path_cipher,
      contentMac: row.content_mac,
      size: Number(row.size),
      mtime: Number(row.mtime),
      updatedAt: Date.now(),
      encoding: row.encoding === "plain" ? "plain" : "e2ee",
      rev: Number(row.rev) + 1,
      pathMac: "",
    };
    return this.transaction("restoreTrash", async () => {
      const policy = await this.lockVaultPolicy(accountId,vaultName);
      if (policy?.converting || (policy?.key_box && !!Number(policy.encrypted) !== (restored.encoding === "e2ee"))) {
        throw new HttpError(409,"Restore items only in their original encryption mode");
      }
      if (await this.lockTip(accountId,fileId)) return undefined;
      const room = await this.vaultRoom(accountId,vaultName,fileId,restored.size);
      if (room) throw new HttpError(413,room);
      if (!await this.sql.run("DELETE FROM trash WHERE account_id=? AND file_id=? AND rev=? AND content_mac=?",
        [accountId,fileId,row.rev,row.content_mac])) return undefined;
      await this.insertObject(restored);
      await this.appendChange(restored, "upsert");
      if (row.sha256) await this.setObjectHash(accountId, fileId, row.sha256);
      return restored;
    });
  }

  async purgeTrash(accountId: string, olderThan: number, maxFiles: number): Promise<string[]> {
    const removed: string[] = [];
    const rows = await this.sql.all<{ file_id: string; deleted_at: number | string }>(
      "SELECT file_id,deleted_at FROM trash WHERE account_id=? ORDER BY deleted_at DESC,file_id", [accountId]);
    for (const [i,row] of rows.entries()) {
      if (Number(row.deleted_at) >= olderThan && (!maxFiles || i < maxFiles)) continue;
      await this.transaction("purgeTrash", async () => {
        if (await this.lockTip(accountId,row.file_id)) return;
        if (!await this.sql.run("DELETE FROM trash WHERE account_id=? AND file_id=? AND deleted_at=?",
          [accountId,row.file_id,row.deleted_at])) return;
        await this.clearDelta(accountId,row.file_id);
        await this.enqueueBlobCleanup(accountId,"file",[row.file_id]);
        removed.push(row.file_id);
      });
    }
    return removed;
  }

  async vaultLimits(accountId: string, vaultName: string): Promise<{ maxFiles: number; maxBytes: number }> {
    const row = await this.sql.get<{ max_files: number | string | null; max_bytes: number | string | null }>(
      "SELECT max_files, max_bytes FROM vault_policies WHERE account_id = ? AND vault_name = ?",
      [accountId, vaultName],
    );
    return { maxFiles: Number(row?.max_files ?? 0), maxBytes: Number(row?.max_bytes ?? 0) };
  }

  async setVaultLimits(accountId: string, vaultId: string, maxFiles: number, maxBytes: number): Promise<boolean> {
    const vault = await this.findVaultById(accountId, vaultId);
    if (!vault) return false;
    await this.sql.run(
      "UPDATE vault_policies SET max_files = ?, max_bytes = ? WHERE account_id = ? AND vault_name = ? AND (max_files <> ? OR max_bytes <> ?)",
      [maxFiles, maxBytes, accountId, vault.name, maxFiles, maxBytes],
    );
    return true;
  }

  async vaultRoom(accountId: string, vaultName: string, fileId: string, nextSize: number): Promise<string | null> {
    const limits = await this.vaultLimits(accountId, vaultName);
    if (limits.maxFiles <= 0 && limits.maxBytes <= 0) return null;
    const usage = await this.sql.get<{ files: number | string; bytes: number | string | null }>(
      "SELECT COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes FROM objects WHERE account_id = ? AND vault_name = ?",
      [accountId, vaultName],
    );
    const existing = await this.findObject(accountId, fileId);
    const sameVault = existing?.vaultName === vaultName;
    const files = Number(usage?.files ?? 0) + (sameVault ? 0 : 1);
    const bytes = Number(usage?.bytes ?? 0) - (sameVault ? existing.size : 0) + nextSize;
    if (limits.maxFiles > 0 && files > limits.maxFiles) return "This vault has reached its file limit";
    if (limits.maxBytes > 0 && bytes > limits.maxBytes) return "This vault has reached its size limit";
    return null;
  }

  async accountPolicy(accountId: string): Promise<{ trashDays: number; trashMaxFiles: number }> {
    const row = await this.sql.get<{ trash_days: number | string; trash_max_files: number | string }>(
      "SELECT trash_days, trash_max_files FROM account_policies WHERE account_id = ?",
      [accountId],
    );
    if (!row) return { trashDays: 30, trashMaxFiles: 200 };
    return { trashDays: Number(row.trash_days), trashMaxFiles: Number(row.trash_max_files) };
  }

  async setAccountPolicy(accountId: string, trashDays: number, trashMaxFiles: number): Promise<void> {
    const existing = await this.sql.get<{ trash_days: number | string; trash_max_files: number | string }>(
      "SELECT trash_days, trash_max_files FROM account_policies WHERE account_id = ?",
      [accountId],
    );
    if (existing) {
      if (Number(existing.trash_days) === trashDays && Number(existing.trash_max_files) === trashMaxFiles) return;
      await this.sql.run(
        "UPDATE account_policies SET trash_days = ?, trash_max_files = ? WHERE account_id = ?",
        [trashDays, trashMaxFiles, accountId],
      );
      return;
    }
    await this.sql.run(
      "INSERT INTO account_policies (account_id, trash_days, trash_max_files) VALUES (?, ?, ?)",
      [accountId, trashDays, trashMaxFiles],
    );
  }

  async listAccountIds(): Promise<string[]> {
    const rows = await this.sql.all<{ id: string }>("SELECT id FROM accounts");
    return rows.map((row) => row.id);
  }

  async listExpiredGrants(now: number): Promise<{ accountId: string; fileId: string }[]> {
    const rows = await this.sql.all<{ account_id: string; file_id: string }>(
      "SELECT account_id, file_id FROM upload_grants WHERE expires_at <= ?",
      [now],
    );
    return rows.map((row) => ({ accountId: row.account_id, fileId: row.file_id }));
  }

  async setObjectHash(accountId: string, fileId: string, sha256: string): Promise<void> {
    const existing = await this.sql.get<{ file_id: string }>(
      "SELECT file_id FROM object_hashes WHERE account_id = ? AND file_id = ?",
      [accountId, fileId],
    );
    if (existing) {
      await this.sql.run("UPDATE object_hashes SET sha256 = ? WHERE account_id = ? AND file_id = ?", [sha256, accountId, fileId]);
      return;
    }
    await this.sql.run("INSERT INTO object_hashes (account_id, file_id, sha256) VALUES (?, ?, ?)", [accountId, fileId, sha256]);
  }

  async getObjectHash(accountId: string, fileId: string): Promise<string> {
    const row = await this.sql.get<{ sha256: string }>(
      "SELECT sha256 FROM object_hashes WHERE account_id = ? AND file_id = ?",
      [accountId, fileId],
    );
    return row?.sha256 ?? "";
  }

  async deleteObjectHash(accountId: string, fileId: string): Promise<void> {
    await this.sql.run("DELETE FROM object_hashes WHERE account_id = ? AND file_id = ?", [accountId, fileId]);
  }

  async countLogins(): Promise<number> {
    const row = await this.sql.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM login_ids");
    return Number(row?.n ?? 0);
  }

  async countAccounts(): Promise<number> {
    const row = await this.sql.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM accounts");
    return Number(row?.n ?? 0);
  }

  /** Create a password identity atomically. Never attach a new credential to an existing account. */
  async registerLogin(loginId: string, passwordHash: string, passwordSalt: string): Promise<string | undefined> {
    const id = crypto.randomUUID();
    try {
      return await this.transaction("registerLogin", async () => {
        await this.sql.run("INSERT INTO accounts (id, subject, display_name, created_at) VALUES (?, ?, ?, ?)",
          [id, "login:" + loginId, loginId, Date.now()]);
        await this.insertLogin(loginId, id, passwordHash, passwordSalt);
        return id;
      });
    } catch (error) {
      if (isUniqueError(error)) return undefined;
      throw error;
    }
  }

  async insertLogin(loginId: string, accountId: string, passwordHash: string, passwordSalt: string): Promise<void> {
    await this.sql.run(
      "INSERT INTO login_ids (login_id, account_id, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?)",
      [loginId, accountId, passwordHash, passwordSalt, Date.now()],
    );
  }

  async findLogin(loginId: string): Promise<{ loginId: string; accountId: string; passwordHash: string; passwordSalt: string } | undefined> {
    const row = await this.sql.get<{ login_id: string; account_id: string; password_hash: string; password_salt: string }>(
      "SELECT login_id, account_id, password_hash, password_salt FROM login_ids WHERE login_id = ?",
      [loginId],
    );
    if (!row) return undefined;
    return { loginId: row.login_id, accountId: row.account_id, passwordHash: row.password_hash, passwordSalt: row.password_salt };
  }

  async findLoginByAccount(accountId: string): Promise<{ loginId: string; accountId: string } | undefined> {
    const row = await this.sql.get<{ login_id: string; account_id: string }>(
      "SELECT login_id, account_id FROM login_ids WHERE account_id = ?",
      [accountId],
    );
    if (!row) return undefined;
    return { loginId: row.login_id, accountId: row.account_id };
  }

  async updateLoginPassword(loginId: string, passwordHash: string, passwordSalt: string): Promise<void> {
    await this.sql.run(
      "UPDATE login_ids SET password_hash = ?, password_salt = ? WHERE login_id = ?",
      [passwordHash, passwordSalt, loginId],
    );
  }

  async deleteLogin(loginId: string): Promise<void> {
    await this.sql.run("DELETE FROM login_ids WHERE login_id = ?", [loginId]);
  }

  async setDisplayName(accountId: string, displayName: string): Promise<void> {
    await this.sql.run("UPDATE accounts SET display_name = ? WHERE id = ?", [displayName, accountId]);
  }

  async listLogins(): Promise<{ loginId: string; accountId: string; displayName: string }[]> {
    const rows = await this.sql.all<{ login_id: string; account_id: string; display_name: string | null }>(`
      SELECT login_ids.login_id, login_ids.account_id, accounts.display_name
      FROM login_ids LEFT JOIN accounts ON accounts.id = login_ids.account_id
      ORDER BY login_ids.login_id
    `);
    return rows.map((row) => ({ loginId: row.login_id, accountId: row.account_id, displayName: row.display_name ?? "" }));
  }

  async listAccounts(): Promise<Account[]> {
    const rows = await this.sql.all<AccountRow>("SELECT id, subject, display_name, created_at FROM accounts ORDER BY created_at");
    return rows.map((row) => mapAccount(row)).filter((row): row is Account => Boolean(row));
  }
}

export async function openDatabase(config: AppConfig): Promise<SyncDb> {
  const database = config.database.kind === "sqlite"
    ? await openSqlite(config.database.path)
    : config.database.kind === "postgres"
      ? await openPostgres(config.database.url, config.pool)
      : await openMysql(config.database.url, config.pool);
  try {
    if (!database.exclusive) return await initialize(database, config);
    return await database.exclusive(async () => {
      if (database.dialect === "postgres") {
        await database.exec("SELECT pg_advisory_lock(572041)");
        try { return await initialize(database, config); }
        finally { await database.exec("SELECT pg_advisory_unlock(572041)"); }
      }
      const acquired = await database.get<{ok:number}>("SELECT GET_LOCK('inkwell_schema', 30) AS ok");
      if (!Number(acquired?.ok)) throw new Error("Schema lock unavailable");
      try { return await initialize(database, config); }
      finally { await database.exec("SELECT RELEASE_LOCK('inkwell_schema')"); }
    });
  }
  catch (error) { await database.close(); throw error; }
}

async function initialize(database: Queryable, config: AppConfig) {
  const db = new SyncDb(database);
  for (const statement of schema(database.dialect)) {
    await database.exec(statement);
  }
  for (const statement of [
    "ALTER TABLE objects ADD COLUMN encoding VARCHAR(16) NOT NULL DEFAULT 'e2ee'",
    "ALTER TABLE objects ADD COLUMN vault_name VARCHAR(200) NOT NULL DEFAULT ''",
    "ALTER TABLE vault_policies ADD COLUMN vault_id VARCHAR(64) NOT NULL DEFAULT ''",
    "ALTER TABLE objects ADD COLUMN rev BIGINT NOT NULL DEFAULT 1",
    ...versionColumnAlters(),
    "ALTER TABLE changes ADD COLUMN event_at BIGINT",
    "ALTER TABLE changes ADD COLUMN event_path TEXT",
    "ALTER TABLE upload_grants ADD COLUMN upload_id VARCHAR(64) NOT NULL DEFAULT ''",
    "ALTER TABLE objects ADD COLUMN path_mac VARCHAR(64) NOT NULL DEFAULT ''",
    "ALTER TABLE api_tokens ADD COLUMN expires_at BIGINT NOT NULL DEFAULT 0",
    "ALTER TABLE vault_policies ADD COLUMN key_box TEXT",
    "ALTER TABLE vault_policies ADD COLUMN converting VARCHAR(8) NOT NULL DEFAULT ''",
    "ALTER TABLE vault_policies ADD COLUMN max_files BIGINT NOT NULL DEFAULT 0",
    "ALTER TABLE vault_policies ADD COLUMN max_bytes BIGINT NOT NULL DEFAULT 0",
    "ALTER TABLE upload_grants ADD COLUMN sha256 VARCHAR(64) NOT NULL DEFAULT ''",
    "ALTER TABLE pairing_codes ADD COLUMN display_code VARCHAR(64) NOT NULL DEFAULT ''",
    "ALTER TABLE pairing_codes ADD COLUMN label VARCHAR(120) NOT NULL DEFAULT ''",
    "ALTER TABLE pairing_codes ADD COLUMN secret_hash VARCHAR(128) NOT NULL DEFAULT ''",
    "ALTER TABLE pairing_codes ADD COLUMN secret_salt VARCHAR(64) NOT NULL DEFAULT ''",
    "ALTER TABLE pairing_codes ADD COLUMN created_at BIGINT NOT NULL DEFAULT 0",
    "ALTER TABLE pairing_codes ADD COLUMN last_used_at BIGINT NOT NULL DEFAULT 0",
  ]) {
    try {
      await database.exec(statement);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== "42701" && code !== "ER_DUP_FIELDNAME" &&
          !(database.dialect === "sqlite" && /duplicate column name/i.test(String(error)))) throw error;
    }
  }
  // Avoid scanning a vault's retained history on every background check.
  const index = "idx_inkwell_pending_versions";
  if (database.dialect !== "mysql" || !(await database.get(
    "SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='file_versions' AND index_name=? LIMIT 1",
    [index],
  ))) {
    try {
      await database.exec(`CREATE INDEX ${database.dialect === "mysql" ? "" : "IF NOT EXISTS "}${index}
        ON file_versions(account_id, vault_name, kind, sealed, folded_into)`);
    } catch (error) {
      if ((error as {code?:string}).code !== "ER_DUP_KEYNAME") throw error;
    }
  }
  await database.run("DELETE FROM pairing_codes WHERE secret_hash IS NULL OR secret_hash = ''");
  await database.run(
    "UPDATE api_tokens SET expires_at = ? WHERE expires_at IS NULL OR expires_at = 0",
    [Date.now() + config.sessionTtlMs],
  );
  const missing = await database.all<{ account_id: string; vault_name: string }>(
    "SELECT account_id, vault_name FROM vault_policies WHERE vault_id IS NULL OR vault_id = ''",
  );
  for (const row of missing) {
    await database.run(
      "UPDATE vault_policies SET vault_id = ? WHERE account_id = ? AND vault_name = ?",
      [crypto.randomUUID(), row.account_id, row.vault_name],
    );
  }
  return db;
}

function versionColumnAlters(): string[] {
  return [
    "ALTER TABLE file_versions ADD COLUMN kind VARCHAR(16) NOT NULL DEFAULT 'checkpoint'",
    "ALTER TABLE file_versions ADD COLUMN base_version_id VARCHAR(64) NOT NULL DEFAULT ''",
    "ALTER TABLE file_versions ADD COLUMN sealed INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE file_versions ADD COLUMN folded_into VARCHAR(64) NOT NULL DEFAULT ''",
    "ALTER TABLE file_versions ADD COLUMN patch_bytes BIGINT NOT NULL DEFAULT 0",
  ];
}

function schema(dialect: Queryable["dialect"]): string[] {
  const large = dialect === "mysql" ? "LONGTEXT" : "TEXT";
  return [
    jobSchema,
    `CREATE TABLE IF NOT EXISTS login_buckets (
      bucket_id VARCHAR(64) PRIMARY KEY, expires_at BIGINT NOT NULL, hits INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS blob_refs (
      account_id VARCHAR(64) NOT NULL, file_id VARCHAR(64) NOT NULL,
      physical_id VARCHAR(64) NOT NULL, pinned INTEGER NOT NULL,
      PRIMARY KEY(account_id,file_id), UNIQUE(account_id,physical_id)
    )`,
    `CREATE TABLE IF NOT EXISTS accounts (
      id VARCHAR(64) PRIMARY KEY,
      subject VARCHAR(512) NOT NULL UNIQUE,
      display_name VARCHAR(512) NOT NULL,
      created_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS device_codes (
      code VARCHAR(128) PRIMARY KEY,
      account_id VARCHAR(64),
      expires_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS login_codes (
      code VARCHAR(128) PRIMARY KEY,
      account_id VARCHAR(64) NOT NULL,
      state VARCHAR(128) NOT NULL,
      expires_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS pairing_codes (
      code VARCHAR(32) PRIMARY KEY,
      display_code VARCHAR(64) NOT NULL DEFAULT '',
      account_id VARCHAR(64) NOT NULL,
      label VARCHAR(120) NOT NULL DEFAULT '',
      secret_hash VARCHAR(128) NOT NULL DEFAULT '',
      secret_salt VARCHAR(64) NOT NULL DEFAULT '',
      created_at BIGINT NOT NULL DEFAULT 0,
      last_used_at BIGINT NOT NULL DEFAULT 0,
      expires_at BIGINT NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS credentials (
      account_id VARCHAR(64) PRIMARY KEY,
      auth_key VARCHAR(256) NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS api_tokens (
      token_hash VARCHAR(64) PRIMARY KEY,
      account_id VARCHAR(64) NOT NULL,
      created_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS vault_policies (
      account_id VARCHAR(64) NOT NULL,
      vault_name VARCHAR(200) NOT NULL,
      encrypted INTEGER NOT NULL DEFAULT 0,
      vault_id VARCHAR(64) NOT NULL DEFAULT '',
      PRIMARY KEY (account_id, vault_name)
    )`,
    `CREATE TABLE IF NOT EXISTS live_deltas (
      account_id VARCHAR(64) NOT NULL, file_id VARCHAR(64) NOT NULL,
      base_mac VARCHAR(64) NOT NULL, base_size BIGINT NOT NULL, patch_json ${large} NOT NULL,
      edits BIGINT NOT NULL, started_at BIGINT NOT NULL, patch_bytes BIGINT NOT NULL,
      PRIMARY KEY (account_id, file_id)
    )`,
    `CREATE TABLE IF NOT EXISTS objects (
      account_id VARCHAR(64) NOT NULL,
      file_id VARCHAR(64) NOT NULL,
      vault_name VARCHAR(200) NOT NULL DEFAULT '',
      path_cipher ${large} NOT NULL,
      content_mac VARCHAR(64) NOT NULL,
      size BIGINT NOT NULL,
      mtime BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      encoding VARCHAR(16) NOT NULL DEFAULT 'e2ee',
      rev BIGINT NOT NULL DEFAULT 1,
      PRIMARY KEY (account_id, file_id)
    )`,
    `CREATE TABLE IF NOT EXISTS vault_cursors (
      account_id VARCHAR(64) NOT NULL,
      vault_name VARCHAR(200) NOT NULL,
      seq BIGINT NOT NULL,
      PRIMARY KEY (account_id, vault_name)
    )`,
    `CREATE TABLE IF NOT EXISTS changes (
      account_id VARCHAR(64) NOT NULL,
      vault_name VARCHAR(200) NOT NULL,
      seq BIGINT NOT NULL,
      op VARCHAR(16) NOT NULL,
      file_id VARCHAR(64) NOT NULL,
      rev BIGINT NOT NULL DEFAULT 0,
      content_mac VARCHAR(64) NOT NULL DEFAULT '',
      size BIGINT NOT NULL DEFAULT 0,
      mtime BIGINT NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL,
      encoding VARCHAR(16) NOT NULL DEFAULT 'e2ee',
      PRIMARY KEY (account_id, vault_name, seq)
    )`,
    `CREATE TABLE IF NOT EXISTS blobs (
      account_id VARCHAR(64) NOT NULL,
      file_id VARCHAR(64) NOT NULL,
      content ${large} NOT NULL,
      PRIMARY KEY (account_id, file_id)
    )`,
    `CREATE TABLE IF NOT EXISTS upload_grants (
      account_id VARCHAR(64) NOT NULL,
      file_id VARCHAR(64) NOT NULL,
      bytes BIGINT NOT NULL,
      kind VARCHAR(16) NOT NULL,
      expires_at BIGINT NOT NULL,
      PRIMARY KEY (account_id, file_id)
    )`,
    `CREATE TABLE IF NOT EXISTS upload_bodies (
      account_id VARCHAR(64) NOT NULL,
      file_id VARCHAR(64) NOT NULL,
      content ${large} NOT NULL,
      PRIMARY KEY (account_id, file_id)
    )`,
    `CREATE TABLE IF NOT EXISTS file_versions (
      account_id VARCHAR(64) NOT NULL,
      version_id VARCHAR(64) NOT NULL,
      file_id VARCHAR(64) NOT NULL,
      vault_name VARCHAR(200) NOT NULL DEFAULT '',
      path_cipher ${large} NOT NULL,
      content_mac VARCHAR(64) NOT NULL,
      size BIGINT NOT NULL,
      mtime BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      encoding VARCHAR(16) NOT NULL DEFAULT 'e2ee',
      tip_rev BIGINT NOT NULL,
      sync_trigger VARCHAR(16) NOT NULL,
      kind VARCHAR(16) NOT NULL DEFAULT 'checkpoint',
      base_version_id VARCHAR(64) NOT NULL DEFAULT '',
      sealed INTEGER NOT NULL DEFAULT 0,
      folded_into VARCHAR(64) NOT NULL DEFAULT '',
      patch_bytes BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (account_id, version_id)
    )`,
    `CREATE TABLE IF NOT EXISTS version_patches (
      account_id VARCHAR(64) NOT NULL,
      version_id VARCHAR(64) NOT NULL,
      content ${large} NOT NULL,
      PRIMARY KEY (account_id, version_id)
    )`,
    `CREATE TABLE IF NOT EXISTS version_blobs (
      account_id VARCHAR(64) NOT NULL,
      version_id VARCHAR(64) NOT NULL,
      content ${large} NOT NULL,
      PRIMARY KEY (account_id, version_id)
    )`,
    `CREATE TABLE IF NOT EXISTS file_retention (
      account_id VARCHAR(64) NOT NULL,
      file_id VARCHAR(64) NOT NULL,
      auto_limit INTEGER NOT NULL,
      manual_limit INTEGER,
      PRIMARY KEY (account_id, file_id)
    )`,
    `CREATE TABLE IF NOT EXISTS oauth_states (
      state VARCHAR(128) PRIMARY KEY,
      nonce VARCHAR(128) NOT NULL,
      code_verifier VARCHAR(128) NOT NULL,
      device_code VARCHAR(128) NOT NULL,
      expires_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS login_ids (
      login_id VARCHAR(32) PRIMARY KEY,
      account_id VARCHAR(64) NOT NULL UNIQUE,
      password_hash VARCHAR(128) NOT NULL,
      password_salt VARCHAR(64) NOT NULL,
      created_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS account_policies (
      account_id VARCHAR(64) PRIMARY KEY,
      trash_days INTEGER NOT NULL DEFAULT 30,
      trash_max_files INTEGER NOT NULL DEFAULT 200
    )`,
    `CREATE TABLE IF NOT EXISTS trash (
      account_id VARCHAR(64) NOT NULL,
      file_id VARCHAR(64) NOT NULL,
      vault_name VARCHAR(200) NOT NULL,
      path_cipher ${large} NOT NULL,
      content_mac VARCHAR(64) NOT NULL,
      size BIGINT NOT NULL,
      mtime BIGINT NOT NULL,
      encoding VARCHAR(16) NOT NULL,
      rev BIGINT NOT NULL,
      sha256 VARCHAR(64) NOT NULL DEFAULT '',
      deleted_at BIGINT NOT NULL,
      PRIMARY KEY (account_id, file_id)
    )`,
    `CREATE TABLE IF NOT EXISTS object_hashes (
      account_id VARCHAR(64) NOT NULL,
      file_id VARCHAR(64) NOT NULL,
      sha256 VARCHAR(64) NOT NULL,
      PRIMARY KEY (account_id, file_id)
    )`,
    `CREATE TABLE IF NOT EXISTS blob_cleanup (
      account_id VARCHAR(64) NOT NULL,
      kind VARCHAR(16) NOT NULL,
      key_id VARCHAR(64) NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_at BIGINT NOT NULL,
      last_error VARCHAR(512) NOT NULL DEFAULT '',
      PRIMARY KEY (account_id, kind, key_id)
    )`,
  ];
}

function mapAccount(row: AccountRow | undefined): Account | undefined {
  if (!row) return undefined;
  return {
    id: row.id,
    subject: row.subject,
    displayName: row.display_name,
    createdAt: Number(row.created_at),
  };
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function mapObject(row: ObjectSqlRow): ObjectRow {
  const rev = Number(row.rev ?? 1);
  return {
    accountId: row.account_id,
    fileId: row.file_id,
    vaultName: row.vault_name ?? "",
    pathCipher: row.path_cipher,
    contentMac: row.content_mac,
    size: Number(row.size),
    mtime: Number(row.mtime),
    updatedAt: Number(row.updated_at),
    encoding: row.encoding === "plain" ? "plain" : "e2ee",
    rev: Number.isSafeInteger(rev) && rev > 0 ? rev : 1,
    pathMac: row.path_mac ?? "",
  };
}

function mapVersion(row: VersionSqlRow): FileVersionRow {
  const tipRev = Number(row.tip_rev ?? 0);
  return {
    accountId: row.account_id,
    versionId: row.version_id,
    fileId: row.file_id,
    vaultName: row.vault_name ?? "",
    pathCipher: row.path_cipher,
    contentMac: row.content_mac,
    size: Number(row.size),
    mtime: Number(row.mtime),
    createdAt: Number(row.created_at),
    encoding: row.encoding === "plain" ? "plain" : "e2ee",
    tipRev: Number.isSafeInteger(tipRev) && tipRev > 0 ? tipRev : 0,
    syncTrigger: syncTriggerOf(row.sync_trigger),
    kind: row.kind === "delta" ? "delta" : "checkpoint",
    baseVersionId: row.base_version_id ?? "",
    sealed: Number(row.sealed) === 1,
    foldedInto: row.folded_into ?? "",
    patchBytes: Number(row.patch_bytes ?? 0),
  };
}

function syncTriggerOf(value: string | null | undefined): SyncTrigger {
  if (value === "manual" || value === "restore" || value === "auto") return value;
  return "auto";
}

function mapChange(row: ChangeSqlRow): ChangeRow {
  const rev = Number(row.rev ?? 0);
  return {
    seq: Number(row.seq),
    op: row.op === "delete" ? "delete" : "upsert",
    fileId: row.file_id,
    rev: Number.isSafeInteger(rev) && rev > 0 ? rev : 0,
    contentMac: row.content_mac ?? "",
    size: Number(row.size ?? 0),
    mtime: Number(row.mtime ?? 0),
    updatedAt: Number(row.updated_at),
    encoding: row.encoding === "plain" ? "plain" : "e2ee",
  };
}

function isUniqueError(error: unknown): boolean {
  const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  if (code === "23505" || code === "1062" || code === "ER_DUP_ENTRY") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /unique constraint|duplicate key|duplicate entry|SQLITE_CONSTRAINT_UNIQUE/i.test(message);
}
