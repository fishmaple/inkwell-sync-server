import type { Queryable } from "./sql";
import { observe } from "./metrics";

export const jobSchema = `CREATE TABLE IF NOT EXISTS sync_jobs (
  job_id VARCHAR(191) PRIMARY KEY, owner_id VARCHAR(64) NOT NULL,
  available_at BIGINT NOT NULL, attempts INTEGER NOT NULL,
  cursor_value VARCHAR(255) NOT NULL, failed INTEGER NOT NULL
)`;

export interface Lease {
  id: string;
  owner: string;
  cursor: string;
  attempts: number;
}
export class Jobs {
  private readonly now: string;
  constructor(private sql: Queryable) {
    this.now = sql.dialect === "postgres" ? "CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT)"
      : sql.dialect === "mysql" ? "CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS SIGNED)"
      : "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
  }

  async schedule(id: string) {
    const suffix = this.sql.dialect === "mysql" ? "ON DUPLICATE KEY UPDATE job_id=job_id" : "ON CONFLICT(job_id) DO NOTHING";
    await this.sql.run(`INSERT INTO sync_jobs(job_id,owner_id,available_at,attempts,cursor_value,failed)
      VALUES (?, '', 0, 0, '', 0) ${suffix}`, [id]);
  }

  async claim(id: string, ttl: number): Promise<Lease | undefined> {
    const owner = crypto.randomUUID();
    const changed = await this.sql.run(`UPDATE sync_jobs SET owner_id=?, available_at=${this.now}+?
      WHERE job_id=? AND failed=0 AND available_at<=${this.now}`, [owner, ttl, id]);
    if (!changed) return;
    const row = await this.sql.get<{ attempts: number; cursor_value: string }>(
      "SELECT attempts,cursor_value FROM sync_jobs WHERE job_id=? AND owner_id=?", [id, owner]);
    if (row) return { id, owner, cursor: row.cursor_value, attempts: Number(row.attempts) };
  }

  async renew(job: Lease, ttl: number) {
    return this.sql.run(`UPDATE sync_jobs SET available_at=${this.now}+?
      WHERE job_id=? AND owner_id=? AND available_at>${this.now}`, [ttl, job.id, job.owner]);
  }

  async finish(job: Lease, delay: number, cursor = "", attempts = 0, failed = false) {
    return this.sql.run(`UPDATE sync_jobs SET owner_id='', available_at=${this.now}+?, cursor_value=?, attempts=?, failed=?
      WHERE job_id=? AND owner_id=? AND available_at>${this.now}`,
      [delay, cursor, attempts, failed ? 1 : 0, job.id, job.owner]);
  }

  stats() {
    return this.sql.all(`SELECT job_id, attempts, failed, available_at,
      CASE WHEN cursor_value LIKE '%/done' THEN 1 ELSE 0 END AS completed,
      CASE WHEN owner_id='' THEN 0 ELSE 1 END AS running,
      CASE WHEN owner_id<>'' AND available_at<=${this.now} THEN 1 ELSE 0 END AS expired FROM sync_jobs`);
  }
}

export type Task = { id: string; delay: number; run: (job: Lease) => Promise<string | void> };
export function startJobs(jobs: Jobs, tasks: Task[], options: { concurrency: number; attempts: number; lease: number }) {
  let stopped = false;
  let offset = 0;
  const scheduled = new Set<string>();
  const wake = new Map<string,number>();
  const active = new Map<string, Promise<void>>();
  async function execute(task: Task) {
    if (!scheduled.has(task.id)) {
      await jobs.schedule(task.id);
      scheduled.add(task.id);
    }
    const job = await jobs.claim(task.id, options.lease);
    if (!job) return;
    const heartbeat = setInterval(() => {
      void jobs.renew(job, options.lease).catch(() => observe("job_renew_error"));
    }, Math.max(1, Math.floor(options.lease / 3)));
    const start = Date.now();
    try {
      const cursor = await task.run(job);
      if (!await jobs.finish(job, task.delay, cursor || "")) observe("job_lost");
      wake.set(task.id, Date.now() + (cursor?.endsWith("/done") ? 60000 : task.delay));
      observe("job_" + task.id, Date.now() - start);
    } catch {
      const count = job.attempts + 1;
      await jobs.finish(job, Math.min(3600000, 1000 * 2 ** count) + Math.floor(Math.random() * 1000),
        job.cursor, count, count >= options.attempts);
      console.error("Background task failed", task.id, count);
      observe("job_failure");
    } finally { clearInterval(heartbeat); }
  }
  const tick = () => {
    if (stopped) return;
    for (let i = 0; i < tasks.length && active.size < options.concurrency; i++) {
      const task = tasks[offset++ % tasks.length];
      if (active.has(task.id) || (wake.get(task.id) ?? 0) > Date.now()) continue;
      active.set(task.id, execute(task).catch(() => observe("job_queue_error")).finally(() => active.delete(task.id)));
    }
  };
  const timer = setInterval(tick, 1000);
  timer.unref();
  tick();
  return async () => { stopped = true; clearInterval(timer); await Promise.all(active.values()); };
}
