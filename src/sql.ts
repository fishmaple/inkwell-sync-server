import { AsyncLocalStorage } from "node:async_hooks";
import { Admission, defaults, type PoolSettings } from "./pool";
import { observe } from "./metrics";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export type Dialect = "sqlite" | "postgres" | "mysql";

export interface Queryable {
  readonly dialect: Dialect;
  exec(sql: string): Promise<void>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  run(sql: string, params?: unknown[]): Promise<number>;
  poolStats?(): { active: number; waiting: number; max: number };
  exclusive?<T>(work: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openSqlite(path: string): Promise<Queryable> {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  return {
    dialect: "sqlite",
    async exec(sql: string) {
      db.exec(sql);
    },
    async get<T>(sql: string, params: unknown[] = []) {
      return db.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined;
    },
    async all<T>(sql: string, params: unknown[] = []) {
      return db.prepare(sql).all(...(params as SQLInputValue[])) as unknown as T[];
    },
    async run(sql: string, params: unknown[] = []) {
      return Number(db.prepare(sql).run(...(params as SQLInputValue[])).changes);
    },
    async close() {
      db.close();
    },
  };
}

interface Lease {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[]; affected: number }>;
  release(broken: boolean): void;
}

export function pooled(dialect: "postgres" | "mysql", settings: PoolSettings,
  acquire: () => Promise<Lease>, end: () => Promise<void>): Queryable {
  const gate = new Admission(settings);
  const context = new AsyncLocalStorage<{ lease: Lease; done: boolean }>();
  async function use<T>(work: (lease: Lease) => Promise<T>, transaction = false): Promise<T> {
    const current = context.getStore();
    if (current) {
      if (transaction || current.done) throw new Error("Nested or expired transaction");
      return work(current.lease);
    }
    return gate.run(async () => {
      const start = Date.now();
      const lease = await acquire();
      observe("pool_acquire", Date.now() - start);
      let broken = false;
      try {
        if (!transaction) return await work(lease);
        const state = { lease, done: false };
        try { return await context.run(state, () => work(lease)); }
        catch (error) { broken = true; throw error; }
        finally { state.done = true; }
      } finally { lease.release(broken); }
    });
  }
  const query = (sql: string, params?: unknown[]) => use(async lease => {
    const start = Date.now();
    try { return await lease.query(sql, params); }
    finally { observe("sql", Date.now() - start); }
  });
  return {
    dialect,
    poolStats: () => gate.stats(),
    exclusive: work => use(() => work(), true),
    async exec(sql) { await query(sql); },
    async get<T>(sql: string, params?: unknown[]) { return (await query(sql, params)).rows[0] as T | undefined; },
    async all<T>(sql: string, params?: unknown[]) { return (await query(sql, params)).rows as T[]; },
    async run(sql, params) { return (await query(sql, params)).affected; },
    async close() { await gate.close(); await end(); },
  };
}

export async function openPostgres(url: string, settings = defaults): Promise<Queryable> {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url, max: settings.max,
    idleTimeoutMillis: settings.idle, connectionTimeoutMillis: settings.timeout });
  pool.on("error", () => observe("postgres_idle_error"));
  return pooled("postgres", settings, async () => {
    const client = await pool.connect();
    return {
      async query(sql, params) {
        const result = await client.query(toPostgres(sql), params);
        return { rows: result.rows, affected: result.rowCount ?? 0 };
      },
      release: broken => client.release(broken),
    };
  }, () => pool.end());
}

export async function openMysql(url: string, settings = defaults): Promise<Queryable> {
  const mysql = await import("mysql2/promise");
  const pool = mysql.createPool({ uri: url, connectionLimit: settings.max, waitForConnections: false,
    maxIdle: Math.max(0, settings.max - 1), idleTimeout: settings.idle, connectTimeout: settings.timeout });
  return pooled("mysql", settings, async () => {
    const client = await pool.getConnection();
    return {
      async query(sql, params = []) {
        const [result] = await client.query(sql, params);
        return { rows: Array.isArray(result) ? result : [], affected: (result as { affectedRows?: number }).affectedRows ?? 0 };
      },
      release: broken => broken ? client.destroy() : client.release(),
    };
  }, () => pool.end());
}

export function toPostgres(sql: string): string {
  let index = 0;
  return sql.replaceAll("?", () => `$${++index}`);
}
