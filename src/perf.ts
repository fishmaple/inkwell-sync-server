/** Slow-operation logging. Set PERF_LOG_MS to change the threshold. */
export const PERF_LOG_MS = Number(process.env.PERF_LOG_MS ?? 300);

export function perfLog(message: string, fields?: Record<string, string | number | boolean | undefined>): void {
  const suffix = fields
    ? " " + Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${String(value)}`)
      .join(" ")
    : "";
  console.log(`[perf] ${new Date().toISOString()} ${message}${suffix}`);
}

export function logSlow(message: string, ms: number, fields?: Record<string, string | number | boolean | undefined>, threshold = PERF_LOG_MS): void {
  if (ms >= threshold) perfLog(message, { ...fields, ms });
}
