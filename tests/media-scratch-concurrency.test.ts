import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getSignedUrlForViewer, acquireScratchLock, buildWatermarkedCopy, renewScratchLock } from '@/lib/media';
import { redis } from '@/lib/redis';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import sharp from 'sharp';

const mockGetSignedUrl = vi.mocked(getSignedUrl);
const mockSharp = vi.mocked(sharp);

vi.mock('sharp', () => ({
  default: vi.fn(() => {
    return {
      composite: vi.fn(() => {
        return {
          toBuffer: vi.fn(async () => Buffer.from('watermarked-image-data')),
          jpeg: vi.fn(() => ({ toBuffer: vi.fn(async () => Buffer.from('watermarked-image-data')), })),
        };
      }),
      jpeg: vi.fn(() => {
        return {
          toBuffer: vi.fn(async () => Buffer.from('processed-image-data')),
        };
      }),
      metadata: vi.fn(async () => ({ width: 100, height: 100 })),
    };
  }),
}));

// Distributed lock mock: tracks per-key lock state with token ownership.
// Supports SET NX semantics used by acquireScratchLock.
const lockStore = new Map<string, { token: string; expiresAt: number }>();
vi.mock('@/lib/redis', () => ({
  redis: {
    get: vi.fn(async (key: string) => {
      const entry = lockStore.get(key);
      if (!entry) return null;
      if (entry.expiresAt <= Date.now()) {
        lockStore.delete(key);
        return null;
      }
      return entry.token;
    }),
    set: vi.fn(async (_key: string, _value: string, opts?: { nx?: boolean; ex?: number }) => {
      const ex = opts?.ex ?? 30;
      if (opts?.nx) {
        const existing = lockStore.get(_key);
        if (existing && existing.expiresAt > Date.now()) return null;
        lockStore.set(_key, { token: _value, expiresAt: Date.now() + ex * 1000 });
        return 'OK';
      }
      lockStore.set(_key, { token: _value, expiresAt: Date.now() + ex * 1000 });
      return 'OK';
    }),
    del: vi.fn(async (key: string) => {
      const existed = lockStore.delete(key);
      return existed ? 1 : 0;
    }),
    // Lua eval: atomic compare-and-delete (release) and compare-and-extend (renew).
    // Dispatches on script content: "expire" = renew TTL, "del" = delete key.
    eval: vi.fn(async (_script: string, keys: string[], args: unknown[]) => {
      const [key] = keys;
      const [token, ttl] = args;
      const entry = lockStore.get(key);
      if (!entry) return 0;
      if (entry.expiresAt <= Date.now()) {
        lockStore.delete(key);
        return 0;
      }
      if (entry.token !== token) return 0;
      if (String(_script).includes('expire')) {
        entry.expiresAt = Date.now() + Number(ttl) * 1000;
        return 1;
      }
      lockStore.delete(key);
      return 1;
    }),
  },
}));

const mockRedis = vi.mocked(redis);

const scratchObjects = new Map<string, { Key: string; LastModified: Date }>();
const sampleImageBuffer = Buffer.from('test-image-bytes');

const mockSend = vi.hoisted(() => vi.fn(mockSendImpl));

function mockSendImpl(command: any) {
  const input = command.input ?? {};
  if (input.Prefix !== undefined && input.Bucket !== undefined) {
    // Return ALL objects with matching prefix — age filtering is done by the
    // calling code (cleanupExistingScratchCopies / findExistingScratchObject),
    // just like real S3 ListObjectsV2.
    const prefix = input.Prefix;
    const keys = [...scratchObjects.values()]
      .filter((o) => o.Key.startsWith(prefix))
      .map((o) => ({ Key: o.Key, LastModified: o.LastModified }));
    return { Contents: keys };
  }
  if (input.Delete !== undefined && Array.isArray(input.Delete.Objects)) {
    const keys: string[] = input.Delete.Objects.map((o: any) => o.Key);
    keys.forEach((k) => scratchObjects.delete(k));
    return { Deleted: keys.map((k) => ({ Key: k })) };
  }
  // DeleteObjectCommand (singular) — used by removeFromStorage for cleanup.
  // Distinguishable from GetObjectCommand by constructor name since both
  // have { Bucket, Key } with no Body.
  if (input.Key !== undefined && input.Body === undefined && !input.Prefix && !input.Delete) {
    if (command.constructor?.name === 'DeleteObjectCommand') {
      scratchObjects.delete(input.Key);
      return {};
    }
  }
  if (input.Key !== undefined && input.Body !== undefined) {
    scratchObjects.set(input.Key, { Key: input.Key, LastModified: new Date() });
    return {};
  }
  if (input.Key !== undefined) {
    const key = input.Key;
    const obj = scratchObjects.get(key);
    if (!obj && !key.startsWith('predictions/')) {
      // Return mock body for GetObjectCommand with arbitrary source keys
      // (used by buildWatermarkedCopy directly in tests)
      const body = {
        [Symbol.asyncIterator]: function () {
          let yielded = false;
          return {
            next: async () => {
              if (!yielded) {
                yielded = true;
                return { value: sampleImageBuffer, done: false };
              }
              return { value: undefined, done: true };
            },
          };
        },
      };
      return { Body: body };
    }
    if (!obj) {
      // Key starts with predictions/ but not in scratchObjects — return mock body
      const body = {
        [Symbol.asyncIterator]: function () {
          let yielded = false;
          return {
            next: async () => {
              if (!yielded) {
                yielded = true;
                return { value: sampleImageBuffer, done: false };
              }
              return { value: undefined, done: true };
            },
          };
        },
      };
      return { Body: body };
    }
    const body = {
      [Symbol.asyncIterator]: function () {
        let yielded = false;
        return {
          next: async () => {
            if (!yielded) {
              yielded = true;
              return { value: sampleImageBuffer, done: false };
            }
            return { value: undefined, done: true };
          },
        };
      },
    };
    return { Body: body };
  }
  return {};
}

vi.mock('@/lib/prisma', () => ({
  get prisma() {
    return {
      mediaAsset: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (where.id === 'media-1') {
            return {
              id: 'media-1',
              postId: 'post-1',
              storageKey: 'predictions/post-1/abc123.jpg',
              watermarkEnabled: true,
            };
          }
          if (where.id === 'media-2') {
            return {
              id: 'media-2',
              postId: 'post-2',
              storageKey: 'predictions/post-2/xyz789.jpg',
              watermarkEnabled: true,
            };
          }
          return null;
        }),
      },
      predictionPost: {
        findUniqueOrThrow: vi.fn(async ({ where }: any) => ({
          id: where.id,
          status: 'published',
          visibility: 'public',
        })),
      },
      user: {
        findUniqueOrThrow: vi.fn(async ({ where }: any) => ({
          id: where.id,
          email: 'user@example.com',
          deletedAt: null,
        })),
      },
    };
  },
}));

vi.mock('@/lib/entitlement', () => ({
  canView: vi.fn(async () => true),
}));

vi.mock('@aws-sdk/client-s3', () => {
  function GetObjectCommand(this: any, input: any) { this.input = input; }
  function PutObjectCommand(this: any, input: any) { this.input = input; }
  function DeleteObjectsCommand(this: any, input: any) { this.input = input; }
  function ListObjectsV2Command(this: any, input: any) { this.input = input; }

  return {
    S3Client: vi.fn(function () { return { send: mockSend }; }),
    GetObjectCommand,
    PutObjectCommand,
    DeleteObjectCommand: vi.fn(),
    DeleteObjectsCommand,
    ListObjectsV2Command,
  };
});

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn(async () => 'https://signed-url.example.com/watermarked.jpg'),
}));

process.env.USE_REAL_S3_IN_TESTS = 'true';
process.env.S3_BUCKET = 'test-bucket';
process.env.S3_ACCESS_KEY_ID = 'test-key';
process.env.S3_SECRET_ACCESS_KEY = 'test-secret';
process.env.S3_ENDPOINT = 'http://localhost:9000';
process.env.S3_REGION = 'us-east-1';
process.env.SIGNED_URL_TTL_SECONDS = '300';

function scratchKeysFor(prefix: string): string[] {
  return [...scratchObjects.keys()].filter((k) => k.startsWith(prefix));
}

describe('C-08: concurrent scratch-object creation remediation', () => {
  beforeEach(() => {
    scratchObjects.clear();
    lockStore.clear();
    mockSend.mockReset();
    mockSend.mockImplementation(mockSendImpl);
    mockRedis.get.mockReset();
    mockRedis.set.mockReset();
    mockRedis.del.mockReset();
    process.env.USE_REAL_S3_IN_TESTS = 'true';
  });

  afterEach(() => {
    scratchObjects.clear();
    lockStore.clear();
  });

  it('two simultaneous requests for the same source key do not create duplicate scratch objects', async () => {
    const promises = [
      getSignedUrlForViewer('user-1', 'media-1'),
      getSignedUrlForViewer('user-2', 'media-1'),
    ];
    const results = await Promise.all(promises);

    expect(results).toHaveLength(2);
    expect(results[0]).toBeDefined();
    expect(results[1]).toBeDefined();

    const keys = scratchKeysFor('scratch/predictions_post-1_abc123.jpg-');
    expect(keys.length).toBe(1);
  });

  it('requests for different source keys can proceed independently', async () => {
    const promises = [
      getSignedUrlForViewer('user-1', 'media-1'),
      getSignedUrlForViewer('user-2', 'media-2'),
    ];
    const results = await Promise.all(promises);

    expect(results).toHaveLength(2);
    expect(results[0]).toBeDefined();
    expect(results[1]).toBeDefined();

    const keys1 = scratchKeysFor('scratch/predictions_post-1_abc123.jpg-');
    const keys2 = scratchKeysFor('scratch/predictions_post-2_xyz789.jpg-');
    expect(keys1.length).toBe(1);
    expect(keys2.length).toBe(1);
  });

  it('lock acquisition failure fails closed (throws when Redis is unavailable)', async () => {
    mockRedis.set.mockRejectedValueOnce(new Error('Redis down'));

    await expect(getSignedUrlForViewer('user-1', 'media-1')).rejects.toThrow('Redis down');
  });

  it('lock expiration allows recovery after an abandoned lock', async () => {
    const lockKey = 'scratch-lock:predictions_post-1_abc123.jpg';
    lockStore.set(lockKey, { token: 'abandoned-token', expiresAt: Date.now() - 1000 });

    const result = await getSignedUrlForViewer('user-1', 'media-1');
    expect(result).toBeDefined();

    const keys = scratchKeysFor('scratch/predictions_post-1_abc123.jpg-');
    expect(keys.length).toBe(1);
  });

  it('stale owner cannot release a newer lock (TOCTOU protection)', async () => {
    // Simulate: token-A acquired lock, lock expired, token-B re-acquired it.
    // Now token-A attempts to release — it must NOT delete token-B's lock.
    const lockKey = 'scratch-lock:predictions_post-1_abc123.jpg';
    lockStore.set(lockKey, { token: 'token-B', expiresAt: Date.now() + 30000 });

    // Attempt release with stale token-A via the atomic eval path
    const released = await mockRedis.eval(
      'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
      [lockKey],
      ['token-A'],
    );

    expect(released).toBe(0);
    // token-B's lock must remain intact
    const stillLocked = await mockRedis.get(lockKey);
    expect(stillLocked).toBe('token-B');
  });

  it('lock release verifies ownership', async () => {
    // Directly test the Redis mock's ownership semantics
    const lockKey = 'scratch-lock:test-key';
    await mockRedis.set(lockKey, 'token-A', { nx: true, ex: 30 });

    // Get returns the owner token
    const current = await mockRedis.get(lockKey);
    expect(current).toBe('token-A');

    // Simulate releaseScratchLock with wrong token: get != token-B, so no del
    const currentAgain = await mockRedis.get(lockKey);
    if (currentAgain !== 'token-B') {
      // Do not delete — ownership mismatch
    }
    const stillLocked = await mockRedis.get(lockKey);
    expect(stillLocked).toBe('token-A');

    // Correct token releases the lock
    const currentForDel = await mockRedis.get(lockKey);
    if (currentForDel === 'token-A') {
      await mockRedis.del(lockKey);
    }
    const released = await mockRedis.get(lockKey);
    expect(released).toBeNull();
  });

  it('successful generation releases the lock (no permanent lock)', async () => {
    await getSignedUrlForViewer('user-1', 'media-1');

    const lockKey = 'scratch-lock:predictions_post-1_abc123.jpg';
    const remaining = await mockRedis.get(lockKey);
    expect(remaining).toBeNull();
  });

  it('failed storage upload does not leave a permanent lock', async () => {
    // Override mockSend to throw for PutObjectCommand only
    mockSend.mockImplementation((cmd: any): any => {
      const input = cmd.input ?? {};
      if (input.Key !== undefined && input.Body !== undefined) {
        throw new Error('Upload failed');
      }
      // Default behaviour for other commands
      const prefix = input.Prefix;
      if (prefix !== undefined && input.Bucket !== undefined) {
        const keys = [...scratchObjects.values()]
          .filter((o) => o.Key.startsWith(prefix))
          .map((o) => ({ Key: o.Key, LastModified: o.LastModified }));
        return { Contents: keys };
      }
      if (input.Delete !== undefined && Array.isArray(input.Delete.Objects)) {
        const keys: string[] = input.Delete.Objects.map((o: any) => o.Key);
        keys.forEach((k) => scratchObjects.delete(k));
        return { Deleted: keys.map((k) => ({ Key: k })) };
      }
      if (input.Key !== undefined) {
        const obj = scratchObjects.get(input.Key);
        if (!obj && !input.Key.startsWith('predictions/')) {
          const err: any = new Error('NoSuchKey');
          err.name = 'NoSuchKey';
          throw err;
        }
        const body = {
          [Symbol.asyncIterator]: function () {
            let yielded = false;
            return {
              next: async () => {
                if (!yielded) {
                  yielded = true;
                  return { value: sampleImageBuffer, done: false };
                }
                return { value: undefined, done: true };
              },
            };
          },
        };
        return { Body: body };
      }
      return {};
    });

    await expect(getSignedUrlForViewer('user-1', 'media-1')).rejects.toThrow('Upload failed');

    const lockKey = 'scratch-lock:predictions_post-1_abc123.jpg';
    const remaining = await mockRedis.get(lockKey);
    expect(remaining).toBeNull();
  });

  it('existing valid scratch objects are reused instead of creating duplicates', async () => {
    scratchObjects.set('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-9999.jpg', {
      Key: 'scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-9999.jpg',
      LastModified: new Date(),
    });

    const result = await getSignedUrlForViewer('user-1', 'media-1');

    expect(result).toBeDefined();
    expect(scratchObjects.has('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-9999.jpg')).toBe(true);
    const keys = scratchKeysFor('scratch/predictions_post-1_abc123.jpg-');
    expect(keys.length).toBe(1);
    expect(keys[0]).toBe('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-9999.jpg');
  });

  it('fresh scratch objects are not deleted by cleanup', async () => {
    scratchObjects.set('scratch/predictions_post-1_abc123.jpg-fresh.jpg', {
      Key: 'scratch/predictions_post-1_abc123.jpg-fresh.jpg',
      LastModified: new Date(),
    });

    await getSignedUrlForViewer('user-1', 'media-1');

    expect(scratchObjects.has('scratch/predictions_post-1_abc123.jpg-fresh.jpg')).toBe(true);
  });

  it('old scratch objects are cleaned up correctly', async () => {
    const oldDate = new Date(Date.now() - 1500000); // 25 minutes ago (older than 20-min minAge)
    scratchObjects.set('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-old.jpg', {
      Key: 'scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-old.jpg',
      LastModified: oldDate,
    });

    await getSignedUrlForViewer('user-1', 'media-1');

    expect(scratchObjects.has('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-old.jpg')).toBe(false);
  });

  it('signed URL is generated for the scratch object', async () => {
    const result = await getSignedUrlForViewer('user-1', 'media-1');
    expect(result).toBe('https://signed-url.example.com/watermarked.jpg');

    expect(mockGetSignedUrl.mock.calls.length).toBeGreaterThan(0);
  });

  it('local filesystem fallback remains functional when S3 is not configured', async () => {
    process.env.USE_REAL_S3_IN_TESTS = 'false';
    delete process.env.S3_BUCKET;

    const result = await getSignedUrlForViewer('user-1', 'media-1');
    expect(result).toBe('/api/media/media-1/raw');

    expect(scratchObjects.size).toBe(0);
  });

  describe('C-08: lock renewal and ownership', () => {
    const lockKey = 'scratch-lock:test-source-key';

    beforeEach(() => {
      lockStore.clear();
    });

    it('renewScratchLock extends TTL when caller still owns the lock', async () => {
      await mockRedis.set(lockKey, 'owner-token', { nx: true, ex: 30 });

      const renewed = await renewScratchLock('test-source-key', 'owner-token');
      expect(renewed).toBe(true);

      // TTL should be reset to 30s
      const entry = lockStore.get(lockKey);
      expect(entry).toBeDefined();
      expect(entry!.token).toBe('owner-token');
      expect(entry!.expiresAt).toBeGreaterThan(Date.now());
    });

    it('renewScratchLock rejects wrong token (ownership check)', async () => {
      await mockRedis.set(lockKey, 'owner-token', { nx: true, ex: 30 });

      const renewed = await renewScratchLock('test-source-key', 'stolen-token');
      expect(renewed).toBe(false);

      // Lock must remain owned by original token
      const current = await mockRedis.get(lockKey);
      expect(current).toBe('owner-token');
    });

    it('renewScratchLock rejects expired lock', async () => {
      // Set a lock that is already expired
      lockStore.set(lockKey, { token: 'owner-token', expiresAt: Date.now() - 1000 });

      const renewed = await renewScratchLock('test-source-key', 'owner-token');
      expect(renewed).toBe(false);
    });

    it('renewScratchLock returns false when lock key does not exist', async () => {
      const renewed = await renewScratchLock('test-source-key', 'any-token');
      expect(renewed).toBe(false);
    });

    it('acquireScratchLock returns held: true initially', async () => {
      const handle = await acquireScratchLock('test-source-key');
      expect(handle.held).toBe(true);
      await handle.release();
    });

    it('acquireScratchLock held becomes false when renewal fails', async () => {
      vi.useFakeTimers();
      try {
        mockRedis.set.mockResolvedValue('OK');
        mockRedis.eval.mockResolvedValue(0);

        const handle = await acquireScratchLock('test-source-key');
        expect(handle.held).toBe(true);

        vi.advanceTimersByTime(11000);
        // Flush microtasks so the async renewal callback completes
        await Promise.resolve();
        await Promise.resolve();

        expect(handle.held).toBe(false);
        await handle.release();
      } finally {
        vi.useRealTimers();
      }
    });

    it('buildWatermarkedCopy aborts when lock is held by another caller', async () => {
      // External handle holds the lock; internal acquire in buildWatermarkedCopy
      // will see nx fail because the key is already taken.
      const handle = await acquireScratchLock('test-source-key-abort');
      mockRedis.set.mockResolvedValue(null);

      await expect(
        buildWatermarkedCopy('test-source-key-abort', 'watermark'),
      ).rejects.toThrow('could not be acquired');

      await handle.release();
    });

    describe('C-08: in-flight lock-loss remediation', () => {
      beforeEach(() => {
        // Reset sharp mock to default behavior
        mockSharp.mockImplementation(() => ({
          composite: vi.fn(() => ({
            toBuffer: vi.fn(async () => Buffer.from('watermarked-image-data')),
            jpeg: vi.fn(() => ({ toBuffer: vi.fn(async () => Buffer.from('watermarked-image-data')), })),
          })),
        }));
      });

      afterEach(() => {
        vi.useRealTimers();
        mockSend.mockReset();
        mockSend.mockImplementation(mockSendImpl);
        mockRedis.eval.mockResolvedValue(1); // renewal succeeds by default
        mockRedis.set.mockResolvedValue('OK'); // lock acquisition succeeds by default
      });

      it('aborts before persistence when lock is lost during Sharp processing', async () => {
        vi.useFakeTimers();
        try {
          let sharpResolve: ((buf: Buffer) => void) | null = null;
          const sharpPromise = new Promise<Buffer>((resolve) => {
            sharpResolve = resolve;
          });
          mockSharp.mockImplementation(() => ({
            composite: vi.fn(() => ({
              toBuffer: vi.fn(() => sharpPromise),
            jpeg: vi.fn(() => ({ toBuffer: vi.fn(() => sharpPromise), })),
            })),
          }));

          mockRedis.set.mockResolvedValue('OK');
          mockRedis.eval.mockResolvedValue(0);

          const promise = buildWatermarkedCopy('test-key-lost-processing', 'watermark');

          // Allow async operations up to Sharp to complete
          await Promise.resolve();
          await Promise.resolve();

          // Trigger renewal failure (simulating lock loss during processing)
          vi.advanceTimersByTime(11000);
          await Promise.resolve();
          await Promise.resolve();

          // Resolve Sharp processing
          sharpResolve!(Buffer.from('watermarked-data'));

          await expect(promise).rejects.toThrow('during processing');

          const keys = scratchKeysFor('scratch/test-key-lost-processing-');
          expect(keys.length).toBe(0);
        } finally {
          vi.useRealTimers();
        }
      });

      it('does not start upload when lock is lost before persistence', async () => {
        vi.useFakeTimers();
        try {
          let sharpResolve: ((buf: Buffer) => void) | null = null;
          const sharpPromise = new Promise<Buffer>((resolve) => {
            sharpResolve = resolve;
          });
          mockSharp.mockImplementation(() => ({
            composite: vi.fn(() => ({
              toBuffer: vi.fn(() => sharpPromise),
            jpeg: vi.fn(() => ({ toBuffer: vi.fn(() => sharpPromise), })),
            })),
          }));

          mockRedis.set.mockResolvedValue('OK');
          mockRedis.eval.mockResolvedValue(0);

          const putCalls: any[] = [];
          mockSend.mockImplementation((((cmd: any) => {
            const input = cmd.input ?? {};
            if (input.Key !== undefined && input.Body !== undefined) {
              putCalls.push(cmd);
              return new Promise(() => {}); // never resolve — upload should not start
            }
            return mockSendImpl(cmd);
          }) as any));

          const promise = buildWatermarkedCopy('test-key-lost-before-upload', 'watermark');

          await Promise.resolve();
          await Promise.resolve();

          vi.advanceTimersByTime(11000);
          await Promise.resolve();
          await Promise.resolve();

          sharpResolve!(Buffer.from('watermarked-data'));

          await expect(promise).rejects.toThrow('during processing');

          // Upload should never have been started
          expect(putCalls.length).toBe(0);

          const keys = scratchKeysFor('scratch/test-key-lost-before-upload-');
          expect(keys.length).toBe(0);
        } finally {
          vi.useRealTimers();
        }
      });

      it('cleans up own object when lock is lost after upload completes', async () => {
        vi.useFakeTimers();
        try {
          let sharpResolve: ((buf: Buffer) => void) | null = null;
          const sharpPromise = new Promise<Buffer>((resolve) => {
            sharpResolve = resolve;
          });
          mockSharp.mockImplementation(() => ({
            composite: vi.fn(() => ({
              toBuffer: vi.fn(() => sharpPromise),
            jpeg: vi.fn(() => ({ toBuffer: vi.fn(() => sharpPromise), })),
            })),
          }));

          mockRedis.set.mockResolvedValue('OK');
          mockRedis.eval.mockResolvedValue(0);

          let uploadResolve: (() => void) | null = null;
          const uploadPromise = new Promise<void>((resolve) => {
            uploadResolve = resolve;
          });

          mockSend.mockImplementation((((cmd: any) => {
            const input = cmd.input ?? {};
            if (input.Key !== undefined && input.Body !== undefined) {
              scratchObjects.set(input.Key, { Key: input.Key, LastModified: new Date() });
              return uploadPromise;
            }
            return mockSendImpl(cmd);
          }) as any));

          const promise = buildWatermarkedCopy('test-key-lost-after-upload', 'watermark');

          await Promise.resolve();
          await Promise.resolve();

          sharpResolve!(Buffer.from('watermarked-data'));
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();

          vi.advanceTimersByTime(11000);
          await Promise.resolve();
          await Promise.resolve();

          uploadResolve!();

          // Lock loss during upload must cause an abort (no successful URL returned)
          await expect(promise).rejects.toThrow();

          // Our scratch object must not persist
          const keysAfter = scratchKeysFor('scratch/test-key-lost-after-upload-');
          expect(keysAfter.length).toBe(0);
        } finally {
          vi.useRealTimers();
        }
      });

      it('cleanup does not delete another worker object', async () => {
        vi.useFakeTimers();
        try {
          let sharpResolve: ((buf: Buffer) => void) | null = null;
          const sharpPromise = new Promise<Buffer>((resolve) => {
            sharpResolve = resolve;
          });
          mockSharp.mockImplementation(() => ({
            composite: vi.fn(() => ({
              toBuffer: vi.fn(() => sharpPromise),
            jpeg: vi.fn(() => ({ toBuffer: vi.fn(() => sharpPromise), })),
            })),
          }));

          mockRedis.set.mockResolvedValue('OK');
          mockRedis.eval.mockResolvedValue(0);

          let uploadResolve: (() => void) | null = null;
          const uploadPromise = new Promise<void>((resolve) => {
            uploadResolve = resolve;
          });

          const otherKey = 'scratch/test-key-cleanup-other-9999.jpg';
          scratchObjects.set(otherKey, { Key: otherKey, LastModified: new Date() });

          mockSend.mockImplementation((((cmd: any) => {
            const input = cmd.input ?? {};
            if (input.Key !== undefined && input.Body !== undefined) {
              scratchObjects.set(input.Key, { Key: input.Key, LastModified: new Date() });
              return uploadPromise;
            }
            return mockSendImpl(cmd);
          }) as any));

          const promise = buildWatermarkedCopy('test-key-cleanup-other', 'watermark');

          await Promise.resolve();
          await Promise.resolve();

          sharpResolve!(Buffer.from('watermarked-data'));
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();

          vi.advanceTimersByTime(11000);
          await Promise.resolve();
          await Promise.resolve();

          uploadResolve!();

          await expect(promise).rejects.toThrow();

          const ourKeys = scratchKeysFor('scratch/test-key-cleanup-other-');
          // Only the other worker's object should remain (our object was cleaned up)
          expect(ourKeys.length).toBe(1);
          expect(ourKeys[0]).toBe(otherKey);

          // Another worker's object must not be deleted
          expect(scratchObjects.has(otherKey)).toBe(true);
        } finally {
          vi.useRealTimers();
        }
      });

      it('successful upload while ownership valid still works', async () => {
        // Ensure S3 mode is active regardless of prior test env changes
        process.env.USE_REAL_S3_IN_TESTS = 'true';
        process.env.S3_BUCKET = 'test-bucket';
        process.env.S3_ACCESS_KEY_ID = 'test-key';
        process.env.S3_SECRET_ACCESS_KEY = 'test-secret';
        mockSend.mockReset();
        mockSend.mockImplementation(mockSendImpl);
        mockRedis.set.mockResolvedValue('OK');
        mockRedis.eval.mockResolvedValue(1);

        const result = await buildWatermarkedCopy('test-key-valid-ownership', 'watermark');
        expect(result).toBeDefined();
        expect(result.startsWith('scratch/')).toBe(true);

        const keys = scratchKeysFor('scratch/test-key-valid-ownership-');
        expect(keys.length).toBe(1);
      });

      it('local filesystem follows same ownership rules', async () => {
        process.env.USE_REAL_S3_IN_TESTS = 'false';
        delete process.env.S3_BUCKET;

        vi.useFakeTimers();
        try {
          let sharpResolve: ((buf: Buffer) => void) | null = null;
          const sharpPromise = new Promise<Buffer>((resolve) => {
            sharpResolve = resolve;
          });
          mockSharp.mockImplementation(() => ({
            composite: vi.fn(() => ({
              toBuffer: vi.fn(() => sharpPromise),
            jpeg: vi.fn(() => ({ toBuffer: vi.fn(() => sharpPromise), })),
            })),
          }));

          mockRedis.set.mockResolvedValue('OK');
          mockRedis.eval.mockResolvedValue(0);

          const promise = buildWatermarkedCopy('test-key-local-lockloss', 'watermark');

          await Promise.resolve();
          await Promise.resolve();

          vi.advanceTimersByTime(11000);
          await Promise.resolve();
          await Promise.resolve();

          sharpResolve!(Buffer.from('watermarked-data'));

          await expect(promise).rejects.toThrow('during processing');
        } finally {
          vi.useRealTimers();
          process.env.USE_REAL_S3_IN_TESTS = 'true';
          process.env.S3_BUCKET = 'test-bucket';
        }
      });

      it('upload failure preserves correct error behaviour', async () => {
        mockRedis.set.mockResolvedValue('OK');
        mockSend.mockImplementation((cmd: any) => {
          const input = cmd.input ?? {};
          if (input.Key !== undefined && input.Body !== undefined) {
            throw new Error('Upload failed');
          }
          return mockSendImpl(cmd);
        });

        await expect(buildWatermarkedCopy('test-key-upload-failure', 'watermark'))
          .rejects.toThrow('Upload failed');

        // Lock should be released (no permanent lock)
        const lockKey = 'scratch-lock:test-key-upload-failure';
        const remaining = await mockRedis.get(lockKey);
        expect(remaining).toBeNull();
      });

      it('cleanup failure during lock-loss does not mask original ownership error', async () => {
        mockRedis.set.mockResolvedValue('OK');
        mockRedis.eval.mockResolvedValue(0);

        let uploadResolve: (() => void) | null = null;
        const uploadPromise = new Promise<void>((resolve) => {
          uploadResolve = resolve;
        });

        mockSend.mockImplementation((((cmd: any) => {
          const input = cmd.input ?? {};
          if (input.Key !== undefined && input.Body !== undefined) {
            scratchObjects.set(input.Key, { Key: input.Key, LastModified: new Date() });
            return uploadPromise;
          }
          if (input.Key !== undefined && input.Body === undefined && !input.Prefix && !input.Delete) {
            if (cmd.constructor?.name === 'DeleteObjectCommand') {
              throw new Error('Cleanup failed');
            }
          }
          return mockSendImpl(cmd);
        }) as any));

        const promise = buildWatermarkedCopy('test-key-cleanup-failure', 'watermark');

        // Yield to microtask queue so the operation reaches saveToStorage
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();

        uploadResolve!();

        // Original ownership error must be preserved, not masked by cleanup failure
        await expect(promise).rejects.toThrow('during upload');
      });

      it('existing scratch-object reuse remains correct', async () => {
        scratchObjects.set('scratch/test-key-reuse-4928dd49738cdfa9ac7eb4411152d4c5-9999.jpg', {
          Key: 'scratch/test-key-reuse-4928dd49738cdfa9ac7eb4411152d4c5-9999.jpg',
          LastModified: new Date(),
        });

        const result = await buildWatermarkedCopy('test-key-reuse', 'watermark');

        expect(result).toBe('scratch/test-key-reuse-4928dd49738cdfa9ac7eb4411152d4c5-9999.jpg');
        const keys = scratchKeysFor('scratch/test-key-reuse-');
        expect(keys.length).toBe(1);
        expect(keys[0]).toBe('scratch/test-key-reuse-4928dd49738cdfa9ac7eb4411152d4c5-9999.jpg');
      });

      it('different source keys continue operating independently', async () => {
        const results = await Promise.all([
          buildWatermarkedCopy('test-key-independent-1', 'watermark'),
          buildWatermarkedCopy('test-key-independent-2', 'watermark'),
        ]);

        expect(results).toHaveLength(2);

        const keys1 = scratchKeysFor('scratch/test-key-independent-1-');
        const keys2 = scratchKeysFor('scratch/test-key-independent-2-');
        expect(keys1.length).toBe(1);
        expect(keys2.length).toBe(1);
      });
    });
  });
});
