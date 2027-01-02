import type { Queryable } from "./sql";
import type { SyncDb } from "./db";
import { HttpError } from "./http-error";

type Item = {
  file_id: string;
  rev: string | number;
  size: string | number;
  mtime: string | number;
  content_mac: string;
  encoding: string;
  event_path: string | null;
};

function file(row: Item, source: "live" | "trash" | "history") {
  return {
    fileId: row.file_id, rev: Number(row.rev), contentMac: row.content_mac,
    size: Number(row.size), mtime: Number(row.mtime), encoding: row.encoding,
    pathCipher: row.event_path ? JSON.parse(row.event_path) : null, source,
  };
}

// A point is only a change-log cursor. Never copy bodies or extend their retention here.
// SQLite, Postgres and MySQL all support grouping by file and joining the latest sequence.
export async function timeline(db: SyncDb, sql: Queryable, account: string, vault: string,
  at?: number, cursor?: number, summary = false) {
  const head = await db.vaultCursor(account, vault);
  const now = Date.now();
  if (summary) return { cursor: head, now };
  if ((cursor !== undefined && cursor > head) || (at !== undefined && at > now)) {
    throw new HttpError(400, "Invalid restore point");
  }
  const points = await sql.all<{ seq: number | string; stamp: number | string; op: string }>(
    `SELECT seq, COALESCE(event_at, updated_at) AS stamp, op FROM changes
     WHERE account_id=? AND vault_name=? AND seq<=? ORDER BY seq DESC LIMIT 100`, [account, vault, head]);
  const recent = points.map(p => ({ cursor: Number(p.seq), at: Number(p.stamp), op: p.op }));
  const current = await db.listObjects(account, vault);
  let selected = cursor ?? head;
  if (at !== undefined) {
    const point = await sql.get<{ seq: number | string | null }>(
      `SELECT MAX(seq) AS seq FROM changes WHERE account_id=? AND vault_name=? AND seq<=?
       AND COALESCE(event_at, updated_at)<=?`, [account, vault, head, at]);
    selected = Number(point?.seq ?? 0);
  }
  const live = current.map(r => file({
    file_id:r.fileId, rev:r.rev, size:r.size, mtime:r.mtime, content_mac:r.contentMac,
    encoding:r.encoding, event_path:r.pathCipher,
  }, "live"));
  let files = live;
  let approximate = false;
  if (selected !== head || at !== undefined) {
    const legacy = await sql.get(
      "SELECT seq FROM changes WHERE account_id=? AND vault_name=? AND event_at IS NULL AND seq>? LIMIT 1",
      [account, vault, selected]);
    // For pre-upgrade deletions the log stored the last modification time. Never claim precision there.
    approximate = !!legacy || !!(at !== undefined && await sql.get(
      "SELECT seq FROM changes WHERE account_id=? AND vault_name=? AND event_at IS NULL AND op='delete' LIMIT 1",
      [account, vault]));
    const rows = await sql.all<Item>(`
      SELECT c.file_id,c.rev,c.size,c.mtime,c.content_mac,c.encoding,c.event_path
      FROM changes c INNER JOIN (
        SELECT file_id, MAX(seq) AS seq FROM changes
        WHERE account_id=? AND vault_name=? AND seq<=? GROUP BY file_id
      ) latest ON latest.file_id=c.file_id AND latest.seq=c.seq
      WHERE c.account_id=? AND c.vault_name=? AND c.op='upsert'`,
      [account,vault,selected,account,vault]);
    const cutoff = await trashCutoff(db, account);
    const trash = await sql.all<Item>(
      "SELECT file_id,rev,path_cipher AS event_path,content_mac,size,mtime,encoding FROM trash WHERE account_id=? AND vault_name=? AND deleted_at>=?",
      [account,vault,cutoff]);
    const tips = new Map(live.map(f => [f.fileId,f]));
    const deleted = new Map(trash.map(r => [r.file_id,file(r,"trash")]));
    files = rows.map(row => {
      const tip = tips.get(row.file_id) ?? deleted.get(row.file_id);
      if (tip && tip.contentMac === row.content_mac && tip.encoding === row.encoding) {
        const copy = file(row, tip.source);
        if (!copy.pathCipher && copy.rev === tip.rev) copy.pathCipher = tip.pathCipher;
        return copy;
      }
      return file(row, "history");
    });
  }
  if (await db.vaultCursor(account, vault) !== head) throw new HttpError(409, "Vault changed; refresh the preview");
  return { now, cursor: selected, head, recent, files, approximate };
}

async function trashCutoff(db: SyncDb, account: string) {
  return Date.now() - (await db.accountPolicy(account)).trashDays * 86400000;
}

export async function trashItem(db: SyncDb, sql: Queryable, account: string, vault: string, id: string) {
  const row = await sql.get<Item>(
    "SELECT file_id,rev,path_cipher AS event_path,content_mac,size,mtime,encoding FROM trash WHERE account_id=? AND vault_name=? AND file_id=? AND deleted_at>=?",
    [account,vault,id,await trashCutoff(db,account)]);
  return row && file(row,"trash");
}
