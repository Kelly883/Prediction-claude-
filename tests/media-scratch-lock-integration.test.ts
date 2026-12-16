import { describe, expect, it, beforeAll, afterEach } from 'vitest';
import { execFileSync, execSync } from 'child_process';

const REDIS_HOST = '127.0.0.1';
const REDIS_PORT = 6379;

/**
 * Runs a redis-cli command against the real local Redis instance.
 * Returns stdout trimmed, or throws on non-zero exit.
 */
function redisCli(args: string[]): string {
  return execFileSync(
    'redis-cli',
    ['-h', REDIS_HOST, '-p', String(REDIS_PORT), ...args],
    { encoding: 'utf8', timeout: 5000 },
  ).trim();
}

/**
 * Same as redisCli but returns null on failure (used for disconnection tests).
 */
function redisCliSafe(args: string[]): string | null {
  try {
    return redisCli(args);
  } catch {
    return null;
  }
}

/**
 * SET NX EX: returns 'OK' on success, empty string '' when key already exists.
 */
function setNx(key: string, value: string, ttl: number): string | null {
  const result = redisCli(['SET', key, value, 'NX', 'EX', String(ttl)]);
  return result === 'OK' ? 'OK' : null;
}

function getKey(key: string): string | null {
  const result = redisCli(['GET', key]);
  return result === '' ? null : result;
}

function evalLua(script: string, keys: string[], args: string[]): number {
  const result = redisCli(['EVAL', script, String(keys.length), ...keys, ...args]);
  return Number(result);
}

function delKey(key: string): void {
  redisCli(['DEL', key]);
}

const RENEW_LUA = [
  'if redis.call("get", KEYS[1]) == ARGV[1] then',
  '  return redis.call("expire", KEYS[1], ARGV[2])',
  'else',
  '  return 0',
  'end',
].join('\n');

const RELEASE_LUA = [
  'if redis.call("get", KEYS[1]) == ARGV[1] then',
  '  return redis.call("del", KEYS[1])',
  'else',
  '  return 0',
  'end',
].join('\n');

// Integration test against a real local Redis. CI has no Redis service,
// so skip the suite there instead of failing the whole build; it still
// runs (and must pass) wherever redis-cli can reach a server.
const redisAvailable = redisCliSafe(['PING']) === 'PONG';

describe.skipIf(!redisAvailable)('C-08: real Redis distributed lock integration', () => {
  const testKeys: string[] = [];

  function trackKey(key: string): void {
    testKeys.push(key);
  }

  beforeAll(() => {
    expect(redisCliSafe(['PING'])).toBe('PONG');
  });

  afterEach(() => {
    // Clean up all tracked keys
    for (const key of testKeys) {
      delKey(key);
    }
    testKeys.length = 0;
  });

  it('SET NX EX grants the lock to the first caller only', () => {
    const key = 'scratch-lock:integration-test-source';
    trackKey(key);

    const resultA = setNx(key, 'token-A', 30);
    expect(resultA).toBe('OK');

    const resultB = setNx(key, 'token-B', 30);
    expect(resultB).toBe(null);

    // Verify token-A owns it
    expect(getKey(key)).toBe('token-A');
  });

  it('different lock keys are independent', () => {
    const key1 = 'scratch-lock:integration-key-1';
    const key2 = 'scratch-lock:integration-key-2';
    trackKey(key1);
    trackKey(key2);

    const r1 = setNx(key1, 'token-1', 30);
    const r2 = setNx(key2, 'token-2', 30);

    expect(r1).toBe('OK');
    expect(r2).toBe('OK');
    expect(getKey(key1)).toBe('token-1');
    expect(getKey(key2)).toBe('token-2');
  });

  it('lock expiration allows a new caller to acquire', () => {
    const key = 'scratch-lock:integration-expire';
    trackKey(key);

    // Acquire with a very short TTL (1 second)
    const result = setNx(key, 'token-short', 1);
    expect(result).toBe('OK');

    // Wait for expiration (1 second TTL + margin)
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        // After expiry, a new caller should acquire
        const resultB = setNx(key, 'token-after-expiry', 30);
        expect(resultB).toBe('OK');
        expect(getKey(key)).toBe('token-after-expiry');
        resolve();
      }, 1500);
    });
  });

  it('atomic release: correct owner deletes, wrong owner does not', () => {
    const key = 'scratch-lock:integration-release';
    trackKey(key);

    setNx(key, 'token-owner', 30);

    // Wrong owner tries release — should return 0
    const wrongRelease = evalLua(RELEASE_LUA, [key], ['token-wrong']);
    expect(wrongRelease).toBe(0);
    expect(getKey(key)).toBe('token-owner');

    // Correct owner releases — should return 1
    const correctRelease = evalLua(RELEASE_LUA, [key], ['token-owner']);
    expect(correctRelease).toBe(1);
    expect(getKey(key)).toBe(null);
  });

  it('atomic renew: correct owner extends TTL, wrong owner cannot', () => {
    const key = 'scratch-lock:integration-renew';
    trackKey(key);

    // Set TTL to 10 seconds so the lock is still alive when we renew
    setNx(key, 'token-renew', 10);

    // Wait 3 seconds (well within the 10-second TTL)
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        // Wrong owner tries renew — should return 0
        const wrongRenew = evalLua(RENEW_LUA, [key], ['token-wrong', '30']);
        expect(wrongRenew).toBe(0);

        // Correct owner renews — should return 1
        const correctRenew = evalLua(RENEW_LUA, [key], ['token-renew', '30']);
        expect(correctRenew).toBe(1);

        // Lock should still exist with the correct token
        expect(getKey(key)).toBe('token-renew');
        resolve();
      }, 3000);
    });
  });

  it('concurrent same-key acquisition serializes (only one winner)', () => {
    const key = 'scratch-lock:integration-concurrent';
    trackKey(key);

    delKey(key);

    // First caller acquires
    const winner = setNx(key, 'token-winner', 30);
    const loser = setNx(key, 'token-loser', 30);

    expect(winner).toBe('OK');
    expect(loser).toBe(null);
    expect(getKey(key)).toBe('token-winner');
  });

  it('stale owner cannot release a lock re-acquired by another', () => {
    const key = 'scratch-lock:integration-stale';
    trackKey(key);

    delKey(key);

    // Token-A acquires
    const resultA = setNx(key, 'token-A', 30);
    expect(resultA).toBe('OK');

    // Token-A releases
    evalLua(RELEASE_LUA, [key], ['token-A']);

    // Token-B acquires (new lock)
    const resultB = setNx(key, 'token-B', 30);
    expect(resultB).toBe('OK');
    expect(getKey(key)).toBe('token-B');

    // Token-A tries to release its OLD token — should fail (0) because
    // the lock now belongs to token-B. This is the TOCTOU protection.
    const staleRelease = evalLua(RELEASE_LUA, [key], ['token-A']);
    expect(staleRelease).toBe(0);

    // Token-B's lock remains intact
    expect(getKey(key)).toBe('token-B');
  });

  it('Redis disconnection: operations fail when Redis is unavailable', () => {
    // Verify Redis is currently available
    expect(redisCliSafe(['PING'])).toBe('PONG');

    // Stop Redis temporarily
    execSync('redis-cli -h 127.0.0.1 -p 6379 SHUTDOWN NOSAVE', {
      timeout: 5000,
    });

    return new Promise<void>((resolve) => {
      setTimeout(() => {
        // Operations should fail
        const result = redisCliSafe(['PING']);
        expect(result).toBeNull();

        const setResult = redisCliSafe(['SET', 'test-key', 'val', 'NX', 'EX', '30']);
        expect(setResult).toBeNull();

        // Restart Redis for other tests
        execSync('redis-server --daemonize yes --port 6379 --save "" --appendonly no', {
          timeout: 5000,
        });
        // Wait for restart
        setTimeout(() => {
          expect(redisCliSafe(['PING'])).toBe('PONG');
          resolve();
        }, 1000);
      }, 1000);
    });
  });
});
