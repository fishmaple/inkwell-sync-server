import { monitorEventLoopDelay } from "node:perf_hooks";
const bounds = [1, 5, 10, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000, Infinity];
const samples = new Map<string, { count: number; totalMs: number; buckets: number[] }>();
let loop: ReturnType<typeof monitorEventLoopDelay> | undefined;
export function enableMetrics() {
  loop ??= monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
}
// Names must be constants or route patterns, never request paths or tenant IDs.
export function observe(name: string, ms = 0) {
  let row = samples.get(name);
  if (!row) {
    row = { count: 0, totalMs: 0, buckets: bounds.map(() => 0) };
    samples.set(name, row);
  }
  row.count++;
  row.totalMs += ms;
  row.buckets[bounds.findIndex(b => ms <= b)]++;
}
const totals = new Map<string, number>();
export function addBytes(name: string, bytes: number) {
  totals.set(name, (totals.get(name) ?? 0) + bytes);
}
export function metrics() {
  const counters = Object.fromEntries([...samples].map(([key, row]) => {
    const percentile = (p: number) => {
      let n = 0;
      const i = row.buckets.findIndex(b => (n += b) >= row.count * p);
      return bounds[i] === Infinity ? ">10000" : bounds[i];
    };
    return [key, { count: row.count, totalMs: row.totalMs, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) }];
  }));
  return { counters, bytes: Object.fromEntries(totals), uptime: process.uptime(), cpu: process.cpuUsage(), memory: process.memoryUsage(),
    eventLoopP99Ms: loop ? loop.percentile(99) / 1e6 : undefined };
}
