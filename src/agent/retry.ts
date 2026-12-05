export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (attempt: number, delayMs: number, reason: string) => void;
}

export function isRetryableProviderError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as {
    status?: number;
    code?: number | string;
    message?: string;
    error?: { type?: string };
  };
  if (
    record.status === 429 ||
    record.status === 503 ||
    record.status === 529 ||
    record.code === 429 ||
    record.code === 503 ||
    record.code === 529
  ) {
    return true;
  }
  if (
    record.error?.type === 'overloaded_error' ||
    record.error?.type === 'rate_limit_error'
  ) {
    return true;
  }
  const msg = String(record.message ?? err).toUpperCase();
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('529') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('OVERLOADED') ||
    msg.includes('RATE LIMIT') ||
    msg.includes('RATE_LIMIT') ||
    msg.includes('TOO MANY REQUESTS')
  );
}

export function parseRetryDelayMs(err: unknown): number | null {
  if (err && typeof err === 'object') {
    const rec = err as { headers?: Headers | Record<string, string | undefined> };
    let headerVal: string | null | undefined;
    if (rec.headers) {
      if (typeof (rec.headers as Headers).get === 'function') {
        headerVal = (rec.headers as Headers).get('retry-after');
      } else {
        const rawHeaders = rec.headers as Record<string, string | undefined>;
        headerVal = rawHeaders['retry-after'] ?? rawHeaders['Retry-After'];
      }
    }
    if (headerVal) {
      const secs = Number(headerVal);
      if (!Number.isNaN(secs) && secs > 0) {
        return Math.ceil(secs * 1000);
      }
    }
  }

  const msg = err instanceof Error ? err.message : String(err ?? '');
  const secMatch =
    msg.match(/retry(?:\s+in|Delay["']?\s*[:=]\s*["']?)\s*(\d+(?:\.\d+)?)\s*s/i) ??
    msg.match(/retry-after["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/i);
  if (secMatch) {
    const secs = Number(secMatch[1]);
    if (!Number.isNaN(secs) && secs > 0) {
      return Math.ceil(secs * 1000);
    }
  }
  return null;
}

export async function callWithRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 4;
  const baseDelayMs = options.baseDelayMs ?? 3_000;
  const maxDelayMs = options.maxDelayMs ?? 60_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isRetryableProviderError(err)) {
        throw err;
      }
      attempt += 1;
      const hintedMs = parseRetryDelayMs(err);
      const expBackoffMs = baseDelayMs * Math.pow(2, attempt - 1);
      const jitterMs = Math.floor(Math.random() * 500);
      const delayMs = Math.min(maxDelayMs, Math.max(hintedMs ?? 0, expBackoffMs) + jitterMs);
      const reason = err instanceof Error ? err.message.slice(0, 120) : String(err);
      options.onRetry?.(attempt, delayMs, reason);
      await sleep(delayMs);
    }
  }
}
