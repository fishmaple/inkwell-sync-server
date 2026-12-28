import { AsyncLocalStorage } from "node:async_hooks";
import { HttpError } from "./http-error";
import { observe } from "./metrics";

export interface PoolSettings {
  max: number;
  perUser: number;
  timeout: number;
  idle: number;
  queue: number;
}
export const defaults: PoolSettings = { max: 10, perUser: 3, timeout: 3000, idle: 30000, queue: 100 };

const request = new AsyncLocalStorage<{ account?: string }>();
export function withAccount<T>(account: string | undefined, work: () => T): T {
  return request.run({ account }, work);
}
export function authenticated(account: string) {
  const scope = request.getStore();
  if (scope) scope.account = account;
}

type Waiter = { key: string; grant: () => void; cancel: () => void };

// One physical pool. Skip saturated accounts rather than letting them block other tenants.
export class Admission {
  private used = new Map<string, number>();
  private waiting: Waiter[] = [];
  private active = 0;
  private closed = false;
  private drained?: () => void;
  constructor(private readonly limits: PoolSettings) {}
  stats() { return { active: this.active, waiting: this.waiting.length, max: this.limits.max }; }
  private eligible(key: string) {
    return this.active < this.limits.max && (this.used.get(key) ?? 0) < this.limits.perUser;
  }
  private take(key: string) {
    this.active++;
    this.used.set(key, (this.used.get(key) ?? 0) + 1);
  }
  private release(key: string) {
    this.active--;
    const left = this.used.get(key)! - 1;
    if (left) this.used.set(key, left);
    else this.used.delete(key);
    const i = this.waiting.findIndex(w => this.eligible(w.key));
    if (i >= 0) this.waiting.splice(i, 1)[0].grant();
    if (!this.active) this.drained?.();
  }
  async run<T>(work: () => Promise<T>): Promise<T> {
    const key = request.getStore()?.account || "";
    const start = Date.now();
    const busy = () => new HttpError(503, "Database busy, retry later");
    if (this.closed) throw busy();
    if (this.eligible(key)) this.take(key);
    else {
      if (this.waiting.length >= this.limits.queue) {
        observe("pool_rejected");
        throw busy();
      }
      await new Promise<void>((resolve, reject) => {
        const waiter = { key,
          grant: () => { clearTimeout(timer); this.take(key); resolve(); },
          cancel: () => { clearTimeout(timer); reject(busy()); },
        };
        const timer = setTimeout(() => {
          this.waiting.splice(this.waiting.indexOf(waiter), 1);
          observe("pool_timeout");
          waiter.cancel();
        }, this.limits.timeout);
        this.waiting.push(waiter);
      });
    }
    observe("pool_wait", Date.now() - start);
    try { return await work(); } finally { this.release(key); }
  }
  async close() {
    this.closed = true;
    for (const w of this.waiting.splice(0)) w.cancel();
    if (this.active) await new Promise<void>(resolve => { this.drained = resolve; });
  }
}
