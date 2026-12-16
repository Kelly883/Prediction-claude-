import { Redis } from '@upstash/redis';

/**
 * Redis access layer.
 *
 * In production a *real*, distributed Redis (Upstash) is mandatory: the
 * in-memory fallback is per-instance and therefore cannot provide distributed
 * locking (cron de-duplication) or a shared analysis cache across serverless
 * instances. When misconfigured in production we fail closed instead of
 * silently degrading. In development/test the in-memory store is used.
 */

interface MemoryEntry {
  value: unknown;
  expiresAt: number | null;
}

const inMemoryStore = new Map<string, MemoryEntry>();

// Sorted sets backing the in-memory sliding-window rate limiter simulation
// (member -> score). Keyed by Redis key, mirroring `inMemoryStore` scoping.
const inMemorySortedSets = new Map<string, Map<string, number>>();

function pruneSortedSet(key: string, minScoreInclusive: number): Map<string, number> {
  let set = inMemorySortedSets.get(key);
  if (!set) {
    set = new Map();
    inMemorySortedSets.set(key, set);
  }
  for (const [member, score] of set) {
    if (score <= minScoreInclusive) set.delete(member);
  }
  return set;
}

function oldestScore(set: Map<string, number>): number | null {
  let oldest: number | null = null;
  for (const score of set.values()) {
    if (oldest === null || score < oldest) oldest = score;
  }
  return oldest;
}

function readMemory<T>(key: string): T | null {
  const entry = inMemoryStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
    inMemoryStore.delete(key);
    return null;
  }
  return entry.value as T;
}

export function isDistributedRedisConfigured(): boolean {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

function createInMemoryRedis() {
  return {
    get: async <T = any>(k: string): Promise<T | null> => readMemory<T>(k),
    // Honors SET NX semantics used by the analysis lock and lib/refresh-jti.ts
    // claim-on-consume: when nx is set and the key already exists, return null
    // (claim failed) instead of blindly overwriting.
    set: async (k: string, v: any, opts?: { nx?: boolean; ex?: number }) => {
      if (opts?.nx && readMemory(k) !== null) return null;
      inMemoryStore.set(k, {
        value: v,
        expiresAt: opts?.ex ? Date.now() + opts.ex * 1000 : null,
      });
      return 'OK';
    },
    del: async (k: string) => {
      const existed = inMemoryStore.delete(k);
      return existed ? 1 : 0;
    },
    incr: async (k: string) => {
      const current = Number(readMemory(k) ?? 0) + 1;
      const existing = inMemoryStore.get(k);
      inMemoryStore.set(k, { value: current, expiresAt: existing?.expiresAt ?? null });
      return current;
    },
    expire: async (k: string, seconds: number) => {
      const entry = inMemoryStore.get(k);
      if (!entry) return 0;
      entry.expiresAt = Date.now() + seconds * 1000;
      return 1;
    },
    // Lua eval support for the script families used in this codebase:
    //  1. Sliding-window rate limiter (lib/api/rate-limiter.ts): two sorted-set
    //     keys, ARGV [nowMs, rps, rpm, member, secWinMs, minWinMs], returns
    //     [allowed(1|0), waitMs]. Faithfully simulates ZREMRANGEBYSCORE pruning,
    //     ZCARD limits, oldest-entry wait calculation, and ZADD on allow.
    //  2. @upstash/ratelimit sliding-window script (used by lib/ratelimit.ts via
    //     `Ratelimit.slidingWindow(...).limit()`): KEYS [current, previous, dynLimit?],
    //     ARGV [tokens, now, windowMs, incrementBy]. Weighted previous-window count
    //     plus current count gates admission; returns [remaining, effectiveLimit]
    //     or [-1, effectiveLimit] when over the limit.
    //  3. Compare-and-delete / compare-and-extend lock scripts (lib/media.ts,
    //     lib/analysis/*): single key, ARGV[0] is the owner token; scripts
    //     containing EXPIRE renew the TTL, others release (delete) the key.
    //     Returns 1 when the caller owns the lock (and the action applied), else 0.
    // Unsupported scripts throw instead of returning a misleading value.
    eval: async (_script: string, keys: string[], args: unknown[]) => {
      const script = String(_script);

      if (script.includes('percentageInCurrent') && script.includes('INCRBY')) {
        const [currentKey, previousKey, dynamicLimitKey] = keys;
        const tokens = Number(args[0]);
        const now = Number(args[1]);
        const windowMs = Number(args[2]);
        const incrementBy = Number(args[3] ?? 1);
        let effectiveLimit = tokens;
        if (dynamicLimitKey) {
          const dyn = readMemory<string>(dynamicLimitKey);
          if (dyn !== null) effectiveLimit = Number(dyn);
        }
        const current = Number(readMemory(currentKey) ?? 0);
        const previousRaw = Number(readMemory(previousKey) ?? 0);
        const weightedPrevious = Math.floor((1 - (now % windowMs) / windowMs) * previousRaw);
        if (incrementBy > 0 && weightedPrevious + current >= effectiveLimit) {
          return [-1, effectiveLimit];
        }
        const newValue = current + incrementBy;
        inMemoryStore.set(currentKey, {
          value: newValue,
          expiresAt: current === 0 ? Date.now() + windowMs * 2 + 1000 : inMemoryStore.get(currentKey)?.expiresAt ?? null,
        });
        return [effectiveLimit - (newValue + weightedPrevious), effectiveLimit];
      }

      if (script.includes('ZREMRANGEBYSCORE')) {
        const [secKey, minKey] = keys;
        const now = Number(args[0]);
        const rps = Number(args[1]);
        const rpm = Number(args[2]);
        const secWin = Number(args[4]);
        const minWin = Number(args[5]);
        const memberId = String(args[3]);
        const secSet = pruneSortedSet(secKey, now - secWin);
        const minSet = pruneSortedSet(minKey, now - minWin);
        if (secSet.size >= rps) {
          const oldest = oldestScore(secSet);
          return [0, oldest === null ? 0 : Math.max(0, oldest + secWin - now)];
        }
        if (minSet.size >= rpm) {
          const oldest = oldestScore(minSet);
          return [0, oldest === null ? 0 : Math.max(0, oldest + minWin - now)];
        }
        secSet.set(memberId, now);
        minSet.set(memberId, now);
        return [1, 0];
      }

      if (keys.length === 1 && /get/i.test(script)) {
        const [key] = keys;
        const [token, ttl] = args;
        const entry = inMemoryStore.get(key);
        if (!entry) return 0;
        if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
          inMemoryStore.delete(key);
          return 0;
        }
        if (entry.value !== token) return 0;
        if (/expire/i.test(script)) {
          entry.expiresAt = Date.now() + Number(ttl) * 1000;
          return 1;
        }
        inMemoryStore.delete(key);
        return 1;
      }

      throw new Error(
        `Unsupported Lua script in in-memory Redis test double (${keys.length} key(s)); ` +
        'only the sliding-window and lock compare scripts used by this codebase are simulated.',
      );
    },
    // @upstash/ratelimit's safeEval expects a NOSCRIPT error to fall back to
    // EVAL with the full script text; mirror real Redis behavior here.
    evalsha: async () => {
      throw new Error('NOSCRIPT No matching script. Please use EVAL.');
    },
  };
}

function createRedisClient(): unknown {
  // Tests never use a real Upstash connection: always use the in-memory store
  // regardless of whether Upstash credentials are present in the environment.
  if (process.env.NODE_ENV === 'test') {
    return createInMemoryRedis();
  }

  if (isDistributedRedisConfigured()) {
    try {
      return new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL as string,
        token: process.env.UPSTASH_REDIS_REST_TOKEN as string,
      });
    } catch (err) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(`Failed to initialise Upstash Redis client: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Distributed Redis is required in production but UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are not set. ' +
        'The in-memory fallback cannot provide distributed locking or a shared cache and is disabled in production.',
    );
  }

  return createInMemoryRedis();
}

// Lazy singleton: the client is created on first use, never at import time. This
// keeps `next build` (which imports route modules) from failing when production
// Redis env vars are absent during the build step while still failing closed at
// runtime in production.
let client: any;

function getClient(): any {
  if (!client) client = createRedisClient();
  return client;
}

export const redis = new Proxy({} as Redis, {
  get(_target, property) {
    const instance = getClient();
    const value = instance[property];
    return typeof value === 'function' ? value.bind(instance) : value;
  },
});
