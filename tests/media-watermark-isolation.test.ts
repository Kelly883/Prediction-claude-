import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildWatermarkedCopy,
  watermarkIdentityHash,
  scratchObjectPrefix,
} from '@/lib/media';
import { redis } from '@/lib/redis';

vi.mock('sharp', () => ({
  default: vi.fn(() => ({
    composite: vi.fn(() => ({ toBuffer: vi.fn(async () => Buffer.from('watermarked')), jpeg: vi.fn(() => ({ toBuffer: vi.fn(async () => Buffer.from('watermarked')) })) })),
    jpeg: vi.fn(() => ({ toBuffer: vi.fn(async () => Buffer.from('processed')) })),
    metadata: vi.fn(async () => ({ width: 100, height: 100 })),
  })),
}));

const lockStore = new Map<string, { token: string; expiresAt: number }>();
vi.mock('@/lib/redis', () => ({
  redis: {
    get: vi.fn(async (key: string) => lockStore.get(key)?.token ?? null),
    set: vi.fn(async (key: string, value: string, opts?: { nx?: boolean; ex?: number }) => {
      if (opts?.nx) {
        const existing = lockStore.get(key);
        if (existing && existing.expiresAt > Date.now()) return null;
      }
      lockStore.set(key, { token: value, expiresAt: Date.now() + (opts?.ex ?? 30) * 1000 });
      return 'OK';
    }),
    del: vi.fn(async (key: string) => (lockStore.delete(key) ? 1 : 0)),
    eval: vi.fn(async (script: string, keys: string[], args: unknown[]) => {
      const entry = lockStore.get(keys[0]);
      if (!entry || entry.token !== args[0]) return 0;
      if (String(script).includes('expire')) {
        entry.expiresAt = Date.now() + Number(args[1]) * 1000;
        return 1;
      }
      lockStore.delete(keys[0]);
      return 1;
    }),
  },
}));

const scratchObjects = new Map<string, { Key: string; LastModified: Date }>();
const mockSend = vi.hoisted(() => vi.fn());
function mockSendImpl(command: any) {
  const input = command.input ?? {};
  if (input.Prefix !== undefined) {
    return {
      Contents: [...scratchObjects.values()]
        .filter((o) => o.Key.startsWith(input.Prefix))
        .map((o) => ({ Key: o.Key, LastModified: o.LastModified })),
    };
  }
  if (input.Delete?.Objects) {
    input.Delete.Objects.forEach((o: any) => scratchObjects.delete(o.Key));
    return { Deleted: input.Delete.Objects };
  }
  if (input.Key !== undefined && input.Body !== undefined) {
    scratchObjects.set(input.Key, { Key: input.Key, LastModified: new Date() });
    return {};
  }
  if (input.Key !== undefined) {
    if (command.constructor?.name === 'DeleteObjectCommand') {
      scratchObjects.delete(input.Key);
      return {};
    }
    return {
      Body: {
        [Symbol.asyncIterator]: async function* () {
          yield Buffer.from('source-image');
        },
      },
    };
  }
  return {};
}

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/entitlement', () => ({ canView: vi.fn(async () => true) }));
vi.mock('@aws-sdk/client-s3', () => {
  function GetObjectCommand(this: any, input: any) { this.input = input; }
  function PutObjectCommand(this: any, input: any) { this.input = input; }
  function DeleteObjectCommand(this: any, input: any) { this.input = input; }
  function DeleteObjectsCommand(this: any, input: any) { this.input = input; }
  function ListObjectsV2Command(this: any, input: any) { this.input = input; }
  return {
    S3Client: vi.fn(function () { return { send: mockSend }; }),
    GetObjectCommand,
    PutObjectCommand,
    DeleteObjectCommand,
    DeleteObjectsCommand,
    ListObjectsV2Command,
  };
});
vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn(async () => 'https://signed.example.com/x'),
}));

process.env.USE_REAL_S3_IN_TESTS = 'true';
process.env.S3_BUCKET = 'test-bucket';
process.env.S3_ACCESS_KEY_ID = 'test-key';
process.env.S3_SECRET_ACCESS_KEY = 'test-secret';
process.env.S3_ENDPOINT = 'http://localhost:9000';
process.env.S3_REGION = 'us-east-1';

const SOURCE = 'predictions/post-1/abc123.jpg';
const ALICE = 'alice@example.com';
const BOB = 'bob@example.com';

// P2-01 regression: scratch reuse was keyed only by sourceKey, so a second
// viewer could be served the first viewer's email-watermarked copy.
describe('P2-01: watermark scratch isolation', () => {
  beforeEach(() => {
    scratchObjects.clear();
    lockStore.clear();
    mockSend.mockReset();
    mockSend.mockImplementation(mockSendImpl);
    vi.mocked(redis.set).mockClear();
  });

  it('identity hash is stable, normalized, and does not contain the email', () => {
    expect(watermarkIdentityHash(ALICE)).toBe(watermarkIdentityHash(' Alice@Example.com '));
    expect(watermarkIdentityHash(ALICE)).not.toBe(watermarkIdentityHash(BOB));
    expect(watermarkIdentityHash(ALICE)).not.toContain('alice');
    expect(scratchObjectPrefix(SOURCE, watermarkIdentityHash(ALICE))).not.toContain(ALICE);
  });

  it('user B never reuses user A\'s watermarked copy of the same image', async () => {
    const keyA = await buildWatermarkedCopy(SOURCE, ALICE);
    const keyB = await buildWatermarkedCopy(SOURCE, BOB);
    expect(keyB).not.toBe(keyA);
    expect(keyA).toContain(watermarkIdentityHash(ALICE));
    expect(keyB).toContain(watermarkIdentityHash(BOB));
    expect(keyA).not.toContain(ALICE);
    expect(keyB).not.toContain(BOB);
    // Both copies coexist; B's request did not delete A's.
    expect(scratchObjects.has(keyA)).toBe(true);
    expect(scratchObjects.has(keyB)).toBe(true);
  });

  it('same viewer reuses their own fresh copy', async () => {
    const first = await buildWatermarkedCopy(SOURCE, ALICE);
    const second = await buildWatermarkedCopy(SOURCE, ALICE);
    expect(second).toBe(first);
  });

  it('concurrent requests from different viewers do not leak attribution', async () => {
    const [keyA, keyB] = await Promise.all([
      buildWatermarkedCopy(SOURCE, ALICE),
      buildWatermarkedCopy(SOURCE, BOB),
    ]);
    expect(keyA).not.toBe(keyB);
    expect(keyA).toContain(watermarkIdentityHash(ALICE));
    expect(keyB).toContain(watermarkIdentityHash(BOB));
  });

  it('cleanup only removes the requesting viewer\'s expired copies', async () => {
    const old = new Date(Date.now() - 60 * 60 * 1000);
    const aliceOld = `${scratchObjectPrefix(SOURCE, watermarkIdentityHash(ALICE))}111.jpg`;
    const bobOld = `${scratchObjectPrefix(SOURCE, watermarkIdentityHash(BOB))}222.jpg`;
    scratchObjects.set(aliceOld, { Key: aliceOld, LastModified: old });
    scratchObjects.set(bobOld, { Key: bobOld, LastModified: old });

    await buildWatermarkedCopy(SOURCE, ALICE);
    expect(scratchObjects.has(aliceOld)).toBe(false);
    expect(scratchObjects.has(bobOld)).toBe(true);
  });

  it('legacy unscoped scratch objects are never reused', async () => {
    const legacy = `scratch/${SOURCE.replace(/\//g, '_')}-${Date.now()}.jpg`;
    scratchObjects.set(legacy, { Key: legacy, LastModified: new Date() });
    const key = await buildWatermarkedCopy(SOURCE, ALICE);
    expect(key).not.toBe(legacy);
    expect(key).toContain(watermarkIdentityHash(ALICE));
  });

  it('Redis failure fails closed instead of bypassing the lock', async () => {
    vi.mocked(redis.set).mockRejectedValueOnce(new Error('Redis down'));
    await expect(buildWatermarkedCopy(SOURCE, ALICE)).rejects.toThrow(/Scratch lock unavailable/);
    expect(scratchObjects.size).toBe(0);
  });
});
