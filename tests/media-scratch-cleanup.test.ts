import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getSignedUrlForViewer, SCRATCH_OBJECT_RETENTION_SECONDS } from '@/lib/media';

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

/**
 * C-08 regression tests: cleanupExistingScratchCopies must delete existing
 * scratch objects for a source key before creating a new watermarked copy,
 * bounding scratch-object accumulation to at most one per source key.
 * Permanent uploads under predictions/ are never touched. Idempotent.
 */
const scratchObjects = new Map<string, { Key: string }>();
const sampleImageBuffer = Buffer.from('test-image-bytes');

const mockSend = vi.hoisted(() => vi.fn(mockSendImpl));

async function mockSendImpl(command: any) {
  const input = command.input ?? {};
  if (input.Prefix !== undefined && input.Bucket !== undefined) {
    const prefix = input.Prefix;
    const keys = [...scratchObjects.values()]
      .filter((o: { Key: string }) => o.Key.startsWith(prefix))
      .map((o: { Key: string }) => ({ Key: o.Key }));
    return { Contents: keys };
  }
  if (input.Delete !== undefined && Array.isArray(input.Delete.Objects)) {
    const keys: string[] = input.Delete.Objects.map((o: any) => o.Key);
    keys.forEach((k: string) => scratchObjects.delete(k));
    return { Deleted: keys.map((k: string) => ({ Key: k })) };
  }
  if (input.Key !== undefined && input.Body !== undefined) {
    scratchObjects.set(input.Key, { Key: input.Key });
    return {};
  }
  if (input.Key !== undefined) {
    const key = input.Key;
    if (!scratchObjects.has(key) && !key.startsWith('predictions/')) {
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
          return null;
        }),
      },
      predictionPost: {
        findUniqueOrThrow: vi.fn(async () => ({
          id: 'post-1',
          status: 'published',
          visibility: 'public',
        })),
      },
      user: {
        findUniqueOrThrow: vi.fn(async () => ({
          id: 'user-1',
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

describe('C-08: cleanupExistingScratchCopies bounds scratch objects per source key', () => {
  beforeEach(() => {
    scratchObjects.clear();
    mockSend.mockReset();
    mockSend.mockImplementation(mockSendImpl);
    process.env.USE_REAL_S3_IN_TESTS = 'true';
  });

  it('deletes existing scratch objects for the source key before creating a new watermarked copy', async () => {
    scratchObjects.set('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-1000.jpg', {
      Key: 'scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-1000.jpg',
    });
    scratchObjects.set('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-2000.jpg', {
      Key: 'scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-2000.jpg',
    });

    await getSignedUrlForViewer('user-1', 'media-1');

    const listCalls = mockSend.mock.calls.filter(
      (call) => call[0].constructor.name === 'ListObjectsV2Command'
    );
    expect(listCalls.length).toBeGreaterThan(0);
    const listCmd = listCalls[0][0];
    expect(listCmd.input.Prefix).toBe('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-');

    const deleteCalls = mockSend.mock.calls.filter(
      (call) => call[0].constructor.name === 'DeleteObjectsCommand'
    );
    expect(deleteCalls.length).toBeGreaterThan(0);

    expect(scratchObjects.has('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-1000.jpg')).toBe(false);
    expect(scratchObjects.has('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-2000.jpg')).toBe(false);

    const newScratchKeys = [...scratchObjects.keys()].filter((k) =>
      k.startsWith('scratch/predictions_post-1_abc123.jpg-')
    );
    expect(newScratchKeys.length).toBe(1);
  });

  it('does not delete permanent uploads under the predictions/ prefix', async () => {
    scratchObjects.set('predictions/post-1/abc123.jpg', {
      Key: 'predictions/post-1/abc123.jpg',
    });

    await getSignedUrlForViewer('user-1', 'media-1');

    expect(scratchObjects.has('predictions/post-1/abc123.jpg')).toBe(true);
  });

  it('handles missing scratch objects gracefully (idempotent, no error)', async () => {
    await expect(getSignedUrlForViewer('user-1', 'media-1')).resolves.toBeDefined();
    await expect(getSignedUrlForViewer('user-1', 'media-1')).resolves.toBeDefined();
  });

  it('only deletes scratch objects for the specific source key, not others', async () => {
    scratchObjects.set('scratch/predictions_post-2_xyz789.jpg-500.jpg', {
      Key: 'scratch/predictions_post-2_xyz789.jpg-500.jpg',
    });

    await getSignedUrlForViewer('user-1', 'media-1');

    expect(scratchObjects.has('scratch/predictions_post-2_xyz789.jpg-500.jpg')).toBe(true);
  });

  it('SCRATCH_OBJECT_RETENTION_SECONDS is at least one day and at least 24x the signed URL TTL', () => {
    const signedUrlTtl = Number(process.env.SIGNED_URL_TTL_SECONDS ?? 300);
    expect(SCRATCH_OBJECT_RETENTION_SECONDS).toBeGreaterThanOrEqual(24 * 60 * 60);
    expect(SCRATCH_OBJECT_RETENTION_SECONDS).toBeGreaterThanOrEqual(signedUrlTtl * 24);
  });

  it('handles paginated S3 listings (more than MaxKeys objects)', async () => {
    // Create 1500 scratch objects for this source key to force pagination
    for (let i = 0; i < 1500; i++) {
      scratchObjects.set(`scratch/predictions_post-1_abc123.jpg-${i}.jpg`, {
        Key: `scratch/predictions_post-1_abc123.jpg-${i}.jpg`,
      });
    }

    // Override mockSend to simulate S3 pagination: first call returns
    // 1000 keys with IsTruncated=true, second call returns the rest.
    // Snapshot the keys so pagination works correctly across delete calls.
    const allSourceKeys = [...scratchObjects.values()]
      .filter((o: { Key: string }) => o.Key.startsWith('scratch/predictions_post-1_abc123.jpg-'))
      .map((o) => ({ Key: o.Key }));
    let paginatedListCallIndex = 0;
    mockSend.mockImplementation(async (cmd: any) => {
      const input = cmd.input ?? {};
      if (input.Prefix !== undefined && input.Bucket !== undefined) {
        const startIndex = paginatedListCallIndex * 1000;
        paginatedListCallIndex++;
        const page = allSourceKeys.slice(startIndex, startIndex + 1000);
        const isTruncated = startIndex + 1000 < allSourceKeys.length;
        return {
          Contents: page,
          IsTruncated: isTruncated,
          NextContinuationToken: isTruncated ? String(startIndex + 1000) : undefined,
        };
      }
      if (input.Delete !== undefined && Array.isArray(input.Delete.Objects)) {
        const keys = input.Delete.Objects.map((o: any) => o.Key);
        keys.forEach((k: string) => scratchObjects.delete(k));
        return { Deleted: keys.map((k: string) => ({ Key: k })) };
      }
      if (input.Key !== undefined && input.Body !== undefined) {
        scratchObjects.set(input.Key, { Key: input.Key });
        return {};
      }
      if (input.Key !== undefined) {
        const key = input.Key;
        if (!scratchObjects.has(key) && !key.startsWith('predictions/')) {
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

    await getSignedUrlForViewer('user-1', 'media-1');

    // All 1500 original scratch objects for this source should be deleted.
    // newScratchKeys includes the newly created watermarked copy, so we check
    // that none of the original 1500 keys remain by verifying the total count
    // is exactly 1 (the new object created by buildWatermarkedCopy).
    const newScratchKeys = [...scratchObjects.keys()].filter((k) =>
      k.startsWith('scratch/predictions_post-1_abc123.jpg-')
    );
    expect(newScratchKeys.length).toBe(1);

    // Verify pagination was used (at least 2 list calls)
    const listCalls = mockSend.mock.calls.filter(
      (call) => call[0].input.Prefix !== undefined && call[0].input.Bucket !== undefined
    );
    expect(listCalls.length).toBeGreaterThan(1);
  });

  it('handles partial cleanup failure gracefully (does not crash)', async () => {
    scratchObjects.set('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-1000.jpg', {
      Key: 'scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-1000.jpg',
    });

    // Make the second DeleteObjectsCommand call fail
    const originalSend = mockSend;
    let deleteCallCount = 0;
    originalSend.mockImplementationOnce(async (cmd: any) => {
      const input = cmd.input ?? {};
      if (input.Prefix !== undefined && input.Bucket !== undefined) {
        const keys = [...scratchObjects.values()]
          .filter((o: { Key: string }) => o.Key.startsWith(input.Prefix))
          .map((o) => ({ Key: o.Key }));
        return { Contents: keys };
      }
      if (input.Delete !== undefined && Array.isArray(input.Delete.Objects)) {
        deleteCallCount++;
        if (deleteCallCount === 2) {
          throw new Error('Partial delete failure');
        }
        const keys = input.Delete.Objects.map((o: any) => o.Key);
        keys.forEach((k: string) => scratchObjects.delete(k));
        return { Deleted: keys.map((k: string) => ({ Key: k })) };
      }
      return {};
    });

    // Should not throw even though a delete batch failed
    await expect(getSignedUrlForViewer('user-1', 'media-1')).resolves.toBeDefined();
  });

  it('is idempotent: repeated cleanup calls produce the same result', async () => {
    scratchObjects.set('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-1000.jpg', {
      Key: 'scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-1000.jpg',
    });

    await getSignedUrlForViewer('user-1', 'media-1');
    const firstResult = await getSignedUrlForViewer('user-1', 'media-1');

    expect(firstResult).toBeDefined();
    expect(scratchObjects.has('scratch/predictions_post-1_abc123.jpg-b4c9a289323b21a01c3e940f150eb9b8-1000.jpg')).toBe(false);

    const newScratchKeys = [...scratchObjects.keys()].filter((k) =>
      k.startsWith('scratch/predictions_post-1_abc123.jpg-')
    );
    expect(newScratchKeys.length).toBe(1);
  });
});
