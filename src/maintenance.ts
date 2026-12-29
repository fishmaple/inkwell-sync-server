import type { AppConfig } from "./config";
import type { SyncDb } from "./db";
import { discardUpload, openR2 } from "./urls";
import type { BlobStore } from "./storage";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function sweepExpiredUploads(config: AppConfig, db: SyncDb): Promise<number> {
  const expired = await db.listExpiredGrants(Date.now());
  for (const item of expired) {
    await discardUpload(config, db, item.accountId, item.fileId);
  }
  return expired.length;
}

export async function sweepTrash(db: SyncDb, blobs: BlobStore): Promise<number> {
  const accounts = await db.listAccountIds();
  let removed = 0;
  for (const accountId of accounts) {
    const policy = await db.accountPolicy(accountId);
    const ids = await db.purgeTrash(accountId, Date.now() - policy.trashDays * DAY_MS, policy.trashMaxFiles);
    removed += ids.length;
  }
  return removed;
}

export async function sweepBlobCleanup(
  db: SyncDb,
  blobs: BlobStore,
  limit = 100,
  config?: AppConfig,
): Promise<number> {
  const rows = await db.listBlobCleanup(limit, Date.now());
  let deleted = 0;
  for (let offset = 0; offset < rows.length; offset += 10) {
    await Promise.all(rows.slice(offset, offset + 10).map(async (row) => {
      try {
        if (row.kind === "upload") {
          if (!config) return;
          await openR2(config)?.deleteStaging(row.accountId,row.keyId);
          await db.deleteUploadBody(row.accountId,row.keyId);
        } else if (row.kind === "version") await blobs.deleteVersion(row.accountId, row.keyId);
        else if (row.kind === "file") await db.detachDeleted(row.accountId, row.keyId);
        else if (!await db.referenced(row.accountId, row.keyId)) await blobs.delete(row.accountId, row.keyId);
        await db.completeBlobCleanup(row.accountId, row.kind, row.keyId);
        deleted++;
      } catch (error) {
        const attempts = row.attempts + 1;
        const nextAt = Date.now() + Math.min(3600_000, 10_000 * 2 ** Math.min(attempts, 8));
        await db.retryBlobCleanup(row.accountId, row.kind, row.keyId, attempts, nextAt, error instanceof Error ? error.message : String(error));
      }
    }));
  }
  return deleted;
}
