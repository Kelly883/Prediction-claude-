import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import { redis } from '@/lib/redis';
import { SLIDING_WINDOW_LUA, parseReserveResult } from '@/lib/api/rate-limiter';

// Verbatim lock scripts used by lib/media.ts and lib/analysis/*.
const RELEASE_LUA = [
  'if redis.call("get", KEYS[1]) == ARGV[1] then',
  '  return redis.call("del", KEYS[1])',
  'else',
  '  return 0',
  'end',
].join('\n');
const RENEW_LUA = [
  'if redis.call("get", KEYS[1]) == ARGV[1] then',
  '  return redis.call("expire", KEYS[1], ARGV[2])',
  'else',
  '  return 0',
  'end',
].join('\n');

describe('in-memory redis sliding-window eval contract', () => {
  let secKey: string;
  let minKey: string;

  beforeEach(() => {
    const prefix = `test-rl:${randomUUID()}`;
    secKey = `${prefix}:s`;
    minKey = `${prefix}:m`;
  });

  const reserve = (now: number, rps: number, rpm: number, secWin = 1000, minWin = 60000) =>
    redis.eval(SLIDING_WINDOW_LUA, [secKey, minKey], [now, rps, rpm, `m:${randomUUID()}`, secWin, minWin]);

  it('allows the first request and returns the tuple shape the limiter parses', async () => {
    const raw = await reserve(10_000, 2, 100);
    expect(raw).toEqual([1, 0]);
    expect(parseReserveResult(raw, 'api-football')).toEqual({ allowed: true, waitMs: 0 });
  });

  it('allows requests within the per-second limit', async () => {
    expect(await reserve(10_000, 2, 100)).toEqual([1, 0]);
    expect(await reserve(10_100, 2, 100)).toEqual([1, 0]);
  });

  it('rejects beyond the per-second limit with a meaningful wait time', async () => {
    await reserve(10_000, 2, 100);
    await reserve(10_100, 2, 100);
    const raw = await reserve(10_200, 2, 100);
    // Oldest entry (10_000) leaves the 1000ms window at 11_000 -> wait 800ms.
    expect(raw).toEqual([0, 800]);
    expect(parseReserveResult(raw, 'api-football')).toEqual({ allowed: false, waitMs: 800 });
  });

  it('rejects beyond the per-minute limit even when the second window is free', async () => {
    await reserve(10_000, 100, 1);
    const raw = await reserve(20_000, 100, 1);
    // Oldest entry (10_000) leaves the 60_000ms window at 70_000 -> wait 50_000ms.
    expect(raw).toEqual([0, 50_000]);
  });

  it('allows requests again after the window expires', async () => {
    await reserve(10_000, 1, 100);
    expect(await reserve(10_500, 1, 100)).toEqual([0, 500]);
    // At 11_001 the 10_000 entry is pruned (score <= now - win), slot frees up.
    expect(await reserve(11_001, 1, 100)).toEqual([1, 0]);
  });

  it('keeps separate keys isolated', async () => {
    const otherPrefix = `test-rl:${randomUUID()}`;
    await reserve(10_000, 1, 100);
    expect(await reserve(10_100, 1, 100)).toEqual([0, 900]);
    const raw = await redis.eval(
      SLIDING_WINDOW_LUA,
      [`${otherPrefix}:s`, `${otherPrefix}:m`],
      [10_100, 1, 100, `m:${randomUUID()}`, 1000, 60000],
    );
    expect(raw).toEqual([1, 0]);
  });
});

describe('in-memory redis lock eval contract', () => {
  let key: string;
  beforeEach(() => {
    key = `test-lock:${randomUUID()}`;
  });

  it('correct owner can release; wrong owner cannot', async () => {
    await redis.set(key, 'owner-token', { ex: 60 });
    expect(await redis.eval(RELEASE_LUA, [key], ['wrong-token'])).toBe(0);
    expect(await redis.get(key)).toBe('owner-token');
    expect(await redis.eval(RELEASE_LUA, [key], ['owner-token'])).toBe(1);
    expect(await redis.get(key)).toBeNull();
  });

  it('renewal validates ownership and extends TTL only for the owner', async () => {
    await redis.set(key, 'owner-token', { ex: 60 });
    expect(await redis.eval(RENEW_LUA, [key], ['wrong-token', '120'])).toBe(0);
    expect(await redis.eval(RENEW_LUA, [key], ['owner-token', '120'])).toBe(1);
    expect(await redis.get(key)).toBe('owner-token');
  });

  it('missing and expired locks return 0', async () => {
    expect(await redis.eval(RELEASE_LUA, [key], ['owner-token'])).toBe(0);
    expect(await redis.eval(RENEW_LUA, [key], ['owner-token', '60'])).toBe(0);
    await redis.set(key, 'owner-token', { ex: -1 });
    expect(await redis.eval(RELEASE_LUA, [key], ['owner-token'])).toBe(0);
  });

  it('analysis-style EXPIRE/DEL scripts (uppercase) dispatch identically', async () => {
    const renewUpper = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('EXPIRE', KEYS[1], ARGV[2]) end return 0`;
    const releaseUpper = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;
    await redis.set(key, 'owner-token', { ex: 60 });
    expect(await redis.eval(renewUpper, [key], ['owner-token', '120'])).toBe(1);
    expect(await redis.eval(releaseUpper, [key], ['owner-token'])).toBe(1);
    expect(await redis.get(key)).toBeNull();
  });

  it('unsupported scripts fail loudly instead of returning a misleading success', async () => {
    await expect(redis.eval('return redis.call("INCR", KEYS[1])', [key], [])).rejects.toThrow(/Unsupported Lua script/);
    // evalsha mirrors real Redis NOSCRIPT so @upstash/ratelimit falls back to eval.
    await expect(redis.evalsha('deadbeef', [key], [])).rejects.toThrow(/NOSCRIPT/);
  });

  it('@upstash/ratelimit slidingWindow enforces its limit through the test double', async () => {
    const { Ratelimit } = await import('@upstash/ratelimit');
    const limiter = new Ratelimit({
      redis: redis as never,
      limiter: Ratelimit.slidingWindow(2, '60 s'),
      prefix: `test-upstash-rl:${randomUUID()}`,
    });
    const id = `user:${randomUUID()}`;
    expect((await limiter.limit(id)).success).toBe(true);
    expect((await limiter.limit(id)).success).toBe(true);
    expect((await limiter.limit(id)).success).toBe(false);
  });
});
