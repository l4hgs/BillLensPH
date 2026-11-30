import { NextResponse } from "next/server";

export interface RateLimitOptions {
  /** Maximum number of allowed requests in the sliding window. */
  limit: number;
  /** Sliding window duration in milliseconds. */
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

const globalForRateLimit = globalThis as typeof globalThis & {
  __billlensRateLimitBuckets?: Map<string, number[]>;
};

const buckets =
  globalForRateLimit.__billlensRateLimitBuckets ??
  (globalForRateLimit.__billlensRateLimitBuckets = new Map<string, number[]>());
const MAX_BUCKETS = 5_000;

/**
 * Lightweight sliding-window rate limiter keyed by `<route>:<userId>`.
 * Works out of the box in Node/serverless runtimes with zero external
 * dependencies; can be swapped to Upstash Redis for multi-region enforcement.
 */
export function checkRateLimit(
  key: string,
  options: RateLimitOptions,
  nowMs: number = Date.now()
): RateLimitResult {
  const cutoff = nowMs - options.windowMs;
  const existing = buckets.get(key) ?? [];
  const active = existing.filter((ts) => ts > cutoff);

  if (active.length >= options.limit) {
    const oldest = active[0] ?? nowMs;
    const retryAfterMs = Math.max(1_000, oldest + options.windowMs - nowMs);
    buckets.set(key, active);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
    };
  }

  active.push(nowMs);
  buckets.set(key, active);

  // Prevent unbounded memory growth across long-lived processes
  if (buckets.size > MAX_BUCKETS) {
    const firstKey = buckets.keys().next().value;
    if (firstKey) buckets.delete(firstKey);
  }

  return {
    allowed: true,
    remaining: Math.max(0, options.limit - active.length),
    retryAfterSeconds: 0,
  };
}

export function peekRateLimit(
  key: string,
  options: RateLimitOptions,
  nowMs: number = Date.now()
): RateLimitResult {
  const cutoff = nowMs - options.windowMs;
  const existing = buckets.get(key) ?? [];
  const active = existing.filter((ts) => ts > cutoff);

  if (active.length === 0) {
    buckets.delete(key);
  } else {
    buckets.set(key, active);
  }

  if (active.length >= options.limit) {
    const oldest = active[0] ?? nowMs;
    const retryAfterMs = Math.max(1_000, oldest + options.windowMs - nowMs);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
    };
  }

  return {
    allowed: true,
    remaining: Math.max(0, options.limit - active.length),
    retryAfterSeconds: 0,
  };
}

export function recordRateLimitFailure(
  key: string,
  options: RateLimitOptions,
  nowMs: number = Date.now()
): RateLimitResult {
  const cutoff = nowMs - options.windowMs;
  const existing = buckets.get(key) ?? [];
  const active = existing.filter((ts) => ts > cutoff);
  active.push(nowMs);
  buckets.set(key, active);

  if (buckets.size > MAX_BUCKETS) {
    const firstKey = buckets.keys().next().value;
    if (firstKey) buckets.delete(firstKey);
  }

  if (active.length >= options.limit) {
    const oldest = active[0] ?? nowMs;
    const retryAfterMs = Math.max(1_000, oldest + options.windowMs - nowMs);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
    };
  }

  return {
    allowed: true,
    remaining: Math.max(0, options.limit - active.length),
    retryAfterSeconds: 0,
  };
}

export function clearRateLimitKey(key: string): void {
  buckets.delete(key);
}

export function resetRateLimitStore(): void {
  buckets.clear();
}

export function rateLimitResponse(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    {
      error: `Too many requests. Please wait ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"} before trying again.`,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfterSeconds),
      },
    }
  );
}
