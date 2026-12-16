import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import sharp from 'sharp';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { prisma } from './prisma';
import { canView } from './entitlement';
import { ApiError } from './rbac';
import { redis } from './redis';

// Clamp to a sane range: an unvalidated huge TTL turns signed URLs into
// long-lived bearer links; NaN/negative values break signing.
const SIGNED_URL_TTL = Math.min(
  900,
  Math.max(60, Number(process.env.SIGNED_URL_TTL_SECONDS ?? 300) || 300),
);

/**
 * Retention period for S3 scratch objects (watermarked copies).
 *
 * Scratch objects are created on-demand when a viewer requests a watermarked
 * image, and the signed URL returned to the viewer is valid for SIGNED_URL_TTL
 * seconds. The scratch object only needs to outlive that window. S3 lifecycle
 * expiration is not immediate (can take up to 24 hours), so we set the
 * retention to a multiple of the TTL with a floor of 1 day to provide a safe
 * upper bound on scratch-object accumulation.
 *
 * Configuration: S3 bucket lifecycle rule targeting the `scratch/` prefix only.
 * Never target `predictions/` or any permanent upload prefix. Deployment of
 * this lifecycle rule is PENDING DEPLOYMENT — it must be applied to the actual
 * S3 bucket via AWS console, CLI, Terraform, or CloudFormation. Mocked tests
 * prove application behaviour only; they do not prove AWS lifecycle expiration
 * is deployed or functioning.
 */
export const SCRATCH_OBJECT_RETENTION_SECONDS = Math.max(
  SIGNED_URL_TTL * 24,
  24 * 60 * 60, // 1 day minimum floor
);

/**
 * Minimum age (in seconds) a scratch object must reach before cleanup is
 * allowed to delete it. Protects against a race where a concurrent request's
 * cleanup deletes a scratch object that this request just created between its
 * own cleanup and PutObjectCommand. Set to 4x the signed URL TTL (minimum 2
 * minutes) so that any object still potentially being served by an active
 * signed URL is never removed mid-flight.
 */
export const SCRATCH_OBJECT_MIN_AGE_SECONDS = Math.max(
  SIGNED_URL_TTL * 4,
  2 * 60, // 2 minute minimum floor
);

/**
 * Distributed per-source-key lock for scratch-object generation.
 *
 * Serialises the cleanup+generate sequence in buildWatermarkedCopy so that
 * concurrent requests for the same source key do not create duplicate scratch
 * objects. Different source keys use different lock keys and never block one
 * another.
 *
 * Uses the same SET NX EX claim-on-consume pattern as lib/refresh-jti.ts:
 *   - Atomic acquisition: first request to SET NX wins; others get null
 *   - Unique token per acquisition: release verifies ownership (compare-and-delete)
 *   - TTL expiration: abandoned locks self-destruct after SCRATCH_LOCK_TTL_SECONDS
 *   - Fail-closed acquisition: if Redis errors or the lock is contended after retries,
 *     acquireScratchLock throws and the request cannot proceed without a lock.
 *     This prevents concurrent scratch-object creation at the cost of
 *     temporarily unavailability when Redis is down.
 *   - Fail-open release: release failures are logged but do not fail the request;
 *     the lock expires via TTL.
 */
const SCRATCH_LOCK_TTL_SECONDS = 30;
const SCRATCH_LOCK_RENEWAL_INTERVAL_MS = 10_000; // Renew every 10s (1/3 of TTL)
const SCRATCH_LOCK_RETRY_DELAY_MS = 100;
const SCRATCH_LOCK_MAX_RETRIES = 5;

/**
 * Lua script for atomic compare-and-delete lock release.
 *
 * Executed on the Redis server as a single atomic operation:
 *   1. GET the lock key's current value
 *   2. Compare it to the caller's token
 *   3. If equal, DEL the key and return 1
 *   4. Otherwise return 0 (lock expired or owned by another caller)
 */
const SCRATCH_LOCK_RELEASE_LUA = [
  'if redis.call("get", KEYS[1]) == ARGV[1] then',
  '  return redis.call("del", KEYS[1])',
  'else',
  '  return 0',
  'end',
].join('\n');

/**
 * Lua script for atomic compare-and-extend lock renewal.
 *
 * Executed on the Redis server as a single atomic operation:
 *   1. GET the lock key's current value
 *   2. Compare it to the caller's token
 *   3. If equal, EXPIRE the key with the new TTL and return 1
 *   4. Otherwise return 0 (lock expired or owned by another caller)
 *
 * A stale owner can never extend another owner's lock because the
 * ownership check and TTL extension happen atomically on the Redis server.
 */
const SCRATCH_LOCK_RENEW_LUA = [
  'if redis.call("get", KEYS[1]) == ARGV[1] then',
  '  return redis.call("expire", KEYS[1], ARGV[2])',
  'else',
  '  return 0',
  'end',
].join('\n');

/**
 * Handle to a held distributed scratch lock.
 *
 * Encapsulates the lock token, automatic renewal, ownership state, and
 * atomic release. Renewal runs on an interval while the lock is held; if
 * renewal ever fails or detects that another caller owns the lock, the
 * interval stops, `held` becomes false, and the lock will expire naturally.
 * The caller must check `held` before creating scratch objects and stop
 * work if the lock is lost.
 */
interface ScratchLockHandle {
  readonly token: string;
  /** True while the lock is still held; becomes false if renewal fails or the lock expires. */
  held: boolean;
  /** Stops renewal and atomically releases the lock if still owned. */
  release: () => Promise<void>;
}

/**
 * Cryptographic hash of the normalized watermark identity (P2-01).
 *
 * Scratch objects are watermarked with the viewer's email. Reuse, cleanup
 * and locking must be scoped to that identity: keying only by sourceKey
 * let a later viewer reuse (and be served) a scratch copy bearing the
 * previous viewer's email. The hash keeps the email itself out of S3 keys
 * and Redis lock keys while making cross-viewer reuse impossible.
 */
export function watermarkIdentityHash(watermarkText: string): string {
  const normalized = watermarkText.trim().toLowerCase();
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 32);
}

/** S3 prefix for one viewer's scratch copies of one source object. */
export function scratchObjectPrefix(sourceKey: string, identityHash: string): string {
  return `scratch/${sourceKey.replace(/\//g, '_')}-${identityHash}-`;
}

function scratchLockKey(sourceKey: string, identityHash?: string): string {
  const base = `scratch-lock:${sourceKey.replace(/\//g, '_')}`;
  return identityHash ? `${base}-${identityHash}` : base;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Atomically renews a scratch lock's TTL if the caller still owns it.
 * Returns true if the lock was extended, false if the lock was lost
 * (expired or owned by another caller).
 */
export async function renewScratchLock(
  sourceKey: string,
  token: string,
  identityHash?: string,
): Promise<boolean> {
  const lockKey = scratchLockKey(sourceKey, identityHash);
  try {
    const result = await redis.eval(
      SCRATCH_LOCK_RENEW_LUA,
      [lockKey],
      [token, String(SCRATCH_LOCK_TTL_SECONDS)],
    );
    return result === 1;
  } catch (err) {
    console.error('Scratch lock renewal failed:', err);
    return false;
  }
}

/**
 * Attempts to acquire a distributed lock for the given source key.
 *
 * Fail-closed: throws if the lock cannot be acquired (Redis unavailable
 * or contended after retries). Callers must not proceed without a lock,
 * as that would recreate the concurrent scratch-object creation race.
 *
 * Starts automatic TTL renewal (every SCRATCH_LOCK_RENEWAL_INTERVAL_MS)
 * so the lock cannot expire mid-processing under normal conditions.
 */
export async function acquireScratchLock(sourceKey: string, identityHash?: string): Promise<ScratchLockHandle> {
  const lockKey = scratchLockKey(sourceKey, identityHash);
  const token = crypto.randomUUID();

  // Tracks whether the lock is still held. Set to false when renewal
  // fails (lock expired or owned by another caller) so that buildWatermarkedCopy
  // can detect lock loss and abort instead of creating a duplicate scratch object.
  let lockHeld = true;

  for (let attempt = 0; attempt <= SCRATCH_LOCK_MAX_RETRIES; attempt++) {
    try {
      const claimed = await redis.set(lockKey, token, {
        nx: true,
        ex: SCRATCH_LOCK_TTL_SECONDS,
      });
      if (claimed !== null && claimed !== undefined) {
        // Start automatic renewal so the lock survives the full
        // cleanup+generate sequence, even if image processing is slow.
        let renewalTimer: NodeJS.Timeout | null = setInterval(async () => {
          const renewed = await renewScratchLock(sourceKey, token, identityHash);
          if (!renewed) {
            lockHeld = false;
            clearInterval(renewalTimer!);
            renewalTimer = null;
          }
        }, SCRATCH_LOCK_RENEWAL_INTERVAL_MS);

        return {
          token,
          get held(): boolean {
            return lockHeld;
          },
          release: async () => {
            if (renewalTimer) {
              clearInterval(renewalTimer);
              renewalTimer = null;
            }
            await releaseScratchLock(sourceKey, token, identityHash);
          },
        };
      }
    } catch (err) {
      throw new Error(
        `Scratch lock unavailable for ${sourceKey}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    if (attempt < SCRATCH_LOCK_MAX_RETRIES) {
      await sleepMs(SCRATCH_LOCK_RETRY_DELAY_MS);
    }
  }

  throw new Error(
    `Scratch lock could not be acquired for ${sourceKey} after ${SCRATCH_LOCK_MAX_RETRIES + 1} attempts`,
  );
}

/**
 * Releases a distributed scratch lock only if the caller still owns it.
 * Uses an atomic Lua script (EVAL) for compare-and-delete so that a lock
 * cannot be deleted by a stale owner after it has expired and been
 * re-acquired by another request (TOCTOU race between separate GET and DEL).
 */
async function releaseScratchLock(sourceKey: string, token: string, identityHash?: string): Promise<void> {
  const lockKey = scratchLockKey(sourceKey, identityHash);
  try {
    await redis.eval(
      SCRATCH_LOCK_RELEASE_LUA,
      [lockKey],
      [token],
    );
    // Released === 1: lock was deleted (we owned it).
    // Released === 0: lock not owned by us or already expired — nothing to do.
  } catch (err) {
    // Lock will expire via TTL; log but do not fail the request
    console.error('Scratch lock release failed:', err);
  }
}

/**
 * Finds the most recent fresh scratch object for the given source key.
 * "Fresh" means younger than SCRATCH_OBJECT_MIN_AGE_SECONDS, i.e. still
 * potentially being served by an active signed URL. Returns the object key
 * or null if none exists.
 */
async function findExistingScratchObject(sourceKey: string, identityHash: string): Promise<string | null> {
  if (!isS3Configured()) return null;
  const s3 = getS3Client();
  const bucket = process.env.S3_BUCKET!;
  // Identity-scoped prefix (P2-01): never reuse another viewer's copy.
  const prefix = scratchObjectPrefix(sourceKey, identityHash);
  const minAgeMs = SCRATCH_OBJECT_MIN_AGE_SECONDS * 1000;
  const now = Date.now();

  let continuationToken: string | undefined;

  try {
    do {
      const listed = await s3.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          MaxKeys: 1000,
          ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
        }),
      );

      const candidates = (listed.Contents ?? []).filter((obj) => {
        if (!obj.Key || !obj.LastModified) return false;
        return now - obj.LastModified.getTime() <= minAgeMs;
      });

      if (candidates.length > 0) {
        candidates.sort(
          (a, b) => b.LastModified!.getTime() - a.LastModified!.getTime(),
        );
        return candidates[0].Key!;
      }

      continuationToken = listed.IsTruncated
        ? (listed.NextContinuationToken ?? undefined)
        : undefined;
    } while (continuationToken);
  } catch (_err) {
    console.error('Failed to find existing scratch object:', _err);
  }

  return null;
}

export const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024; // Strict 5 MB limit
export const MAX_IMAGE_DIMENSION = 10000; // 10,000 px max input width / height safeguard
export const MAX_IMAGE_TOTAL_PIXELS = 50_000_000; // 50 Megapixels max decompression limit

// Standardized responsive uniform dimensions for prediction slips / charts / graphics
export const STANDARDIZED_MAX_WIDTH = 1920;
export const STANDARDIZED_MAX_HEIGHT = 1080;

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png']);

function isS3Configured(): boolean {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
    if (process.env.USE_REAL_S3_IN_TESTS !== 'true') {
      return false;
    }
  }
  const bucket = process.env.S3_BUCKET;
  if (
    !bucket ||
    bucket === 'ci-placeholder' ||
    !process.env.S3_ACCESS_KEY_ID ||
    process.env.S3_ACCESS_KEY_ID === 'ci-placeholder' ||
    !process.env.S3_SECRET_ACCESS_KEY ||
    process.env.S3_SECRET_ACCESS_KEY === 'ci-placeholder'
  ) {
    return false;
  }
  return true;
}

/**
 * Fail closed in production when S3/R2 is not configured. Silently falling
 * back to ephemeral local disk (and unwatermarked proxy serving) after a
 * credential typo is a data-loss and anti-leak-control failure, not a
 * convenience. Local storage remains available outside production.
 */
function assertStorageConfigured(): void {
  if (process.env.NODE_ENV === 'production' && !isS3Configured()) {
    throw new ApiError(503, 'Media storage is not configured.');
  }
}

let s3ClientInstance: S3Client | null = null;
function getS3Client(): S3Client {
  if (!s3ClientInstance) {
    const accessKeyId = process.env.S3_ACCESS_KEY_ID;
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
    // Fail closed: never fall back to placeholder credentials. Callers only
    // reach this when S3 storage is configured (S3_BUCKET set), so missing
    // credentials are a deployment misconfiguration, not a dev convenience.
    if (!accessKeyId || !secretAccessKey) {
      throw new ApiError(503, 'Media storage is not configured.');
    }
    s3ClientInstance = new S3Client({
      endpoint: process.env.S3_ENDPOINT,
      region: process.env.S3_REGION ?? 'auto',
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });
  }
  return s3ClientInstance;
}

const LOCAL_STORAGE_DIR = path.join(process.cwd(), 'storage');

/**
 * Resolves a storage key to an absolute path strictly inside LOCAL_STORAGE_DIR.
 *
 * Keys are generated server-side today (crypto.randomUUID), but treating them
 * as untrusted here is deliberate defense-in-depth: a future caller that
 * derives a key from user input must not be able to read or write outside the
 * storage root (e.g. `../../.env`). Symlinks cannot escape because the
 * resolved path is compared against the resolved base directory.
 */
function resolveLocalStoragePath(key: string): string {
  if (!key || key.includes('\0')) {
    throw new ApiError(400, 'Invalid storage key.');
  }
  const base = path.resolve(LOCAL_STORAGE_DIR);
  const resolved = path.resolve(base, key);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw new ApiError(400, 'Invalid storage key.');
  }
  return resolved;
}

/**
 * Validates binary signature / magic bytes of untrusted image buffer.
 * Rejects any file that does not match JPEG or PNG magic bytes.
 */
export function inspectMagicBytes(buffer: Buffer): 'jpeg' | 'png' {
  if (buffer.length < 8) {
    throw new ApiError(400, 'File is corrupted or too small to be a valid image.');
  }

  // JPEG magic bytes: 0xFF 0xD8 0xFF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }

  // PNG magic bytes: 0x89 0x50 0x4E 0x47 0x0D 0x0A 0x1A 0x0A (\x89PNG\r\n\x1a\n)
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }

  throw new ApiError(400, 'Invalid image format. Only JPG and PNG images are allowed.');
}

export interface SanitizedImageResult {
  buffer: Buffer;
  format: 'jpeg' | 'png';
  extension: 'jpg' | 'png';
  mimeType: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  sha256: string;
}

/**
 * Decodes, validates dimensions, strips metadata (EXIF/GPS/comments),
 * and re-encodes untrusted image binary into a clean sanitized buffer.
 */
export async function sanitizeAndValidateImage(rawBuffer: Buffer, declaredType?: string): Promise<SanitizedImageResult> {
  // 1. Strict size check
  if (!rawBuffer || rawBuffer.length === 0) {
    throw new ApiError(400, 'File is empty.');
  }
  if (rawBuffer.length > MAX_IMAGE_UPLOAD_BYTES) {
    throw new ApiError(400, 'Image must not exceed 5 MB.');
  }

  // 2. MIME type check if provided
  if (declaredType && !ALLOWED_MIME_TYPES.has(declaredType.toLowerCase())) {
    throw new ApiError(400, 'Only JPG and PNG images are allowed.');
  }

  // 3. Binary signature / Magic byte validation
  const detectedFormat = inspectMagicBytes(rawBuffer);

  // 4. Safe image decoding & decompression bomb prevention using Sharp
  let metadata;
  try {
    const pipeline = sharp(rawBuffer, {
      limitInputPixels: MAX_IMAGE_TOTAL_PIXELS,
    });
    metadata = await pipeline.metadata();
  } catch {
    throw new ApiError(400, 'Invalid or corrupted image.');
  }

  const { width, height } = metadata;
  if (!width || !height) {
    throw new ApiError(400, 'Could not read image dimensions.');
  }

  // 5. Dimension safety limit checks
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    throw new ApiError(
      400,
      `Image dimensions exceed the maximum allowed limit (${MAX_IMAGE_DIMENSION}x${MAX_IMAGE_DIMENSION} px).`
    );
  }

  // 6. Metadata stripping, format re-encoding & standardized bounds resizing
  let sanitizedBuffer: Buffer;
  let finalWidth = width;
  let finalHeight = height;

  try {
    const needsDownscale = width > STANDARDIZED_MAX_WIDTH || height > STANDARDIZED_MAX_HEIGHT;

    const buildPipeline = (qualityLevel = 85, colors = 256) => {
      let transformer = sharp(rawBuffer, { limitInputPixels: MAX_IMAGE_TOTAL_PIXELS });

      if (needsDownscale) {
        transformer = transformer.resize({
          width: STANDARDIZED_MAX_WIDTH,
          height: STANDARDIZED_MAX_HEIGHT,
          fit: 'inside',
          withoutEnlargement: true,
        });
      }

      if (detectedFormat === 'jpeg') {
        transformer = transformer.jpeg({
          quality: qualityLevel,
          mozjpeg: true,
          progressive: true,
        });
      } else {
        transformer = transformer.png({
          compressionLevel: 9,
          palette: colors <= 256,
          colors: colors <= 256 ? colors : undefined,
          effort: 7,
        });
      }

      return transformer;
    };

    sanitizedBuffer = await buildPipeline(85).toBuffer();

    // Compression loop if resized buffer still somehow exceeds 5MB
    if (sanitizedBuffer.length > MAX_IMAGE_UPLOAD_BYTES) {
      let quality = 80;
      if (detectedFormat === 'jpeg') {
        while (sanitizedBuffer.length > MAX_IMAGE_UPLOAD_BYTES && quality > 20) {
          quality -= 15;
          sanitizedBuffer = await buildPipeline(quality).toBuffer();
        }
      } else {
        const colorSteps = [256, 192, 128, 64];
        for (const colors of colorSteps) {
          if (sanitizedBuffer.length <= MAX_IMAGE_UPLOAD_BYTES) break;
          sanitizedBuffer = await buildPipeline(quality, colors).toBuffer();
        }
      }
    }

    if (sanitizedBuffer.length > MAX_IMAGE_UPLOAD_BYTES) {
      throw new ApiError(400, 'Image cannot be compressed below 5 MB.');
    }

    const finalMeta = await sharp(sanitizedBuffer).metadata();
    finalWidth = finalMeta.width ?? width;
    finalHeight = finalMeta.height ?? height;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    console.error('Image processing/compression failed:', err);
    throw new ApiError(400, 'Failed to process image.');
  }

  // 7. Calculate SHA-256 hash of the sanitized stored file
  const sha256 = crypto.createHash('sha256').update(sanitizedBuffer).digest('hex');

  return {
    buffer: sanitizedBuffer,
    format: detectedFormat,
    extension: detectedFormat === 'jpeg' ? 'jpg' : 'png',
    mimeType: detectedFormat === 'jpeg' ? 'image/jpeg' : 'image/png',
    width: finalWidth,
    height: finalHeight,
    sha256,
  };
}

/**
 * Saves binary buffer to S3 or local storage
 */
async function saveToStorage(key: string, buffer: Buffer, mimeType: string): Promise<void> {
  if (isS3Configured()) {
    const s3 = getS3Client();
    const bucket = process.env.S3_BUCKET!;
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: buffer,
        ContentType: mimeType,
        CacheControl: 'private, no-store',
      })
    );
  } else {
    assertStorageConfigured();
    const filePath = resolveLocalStoragePath(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, buffer);
  }
}

/**
 * Removes file from storage
 */
async function removeFromStorage(key: string): Promise<void> {
  // Propagate failures: callers must not report deletion success (or drop
  // the DB row) while the object still exists in storage.
  if (isS3Configured()) {
    const s3 = getS3Client();
    const bucket = process.env.S3_BUCKET!;
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  } else {
    const filePath = resolveLocalStoragePath(key);
    await fs.unlink(filePath).catch((err: any) => {
      if (err?.code !== 'ENOENT') throw err;
    });
  }
}

/** Delete every watermarked scratch copy derived from a source key. */
async function deleteScratchCopiesForSource(sourceKey: string): Promise<void> {
  if (!isS3Configured()) return;
  const s3 = getS3Client();
  const bucket = process.env.S3_BUCKET!;
  const prefix = `scratch/${sourceKey.replace(/\//g, '_')}-`;
  let continuationToken: string | undefined;
  do {
    const listed = await s3.send(new ListObjectsV2Command({
      Bucket: bucket, Prefix: prefix, MaxKeys: 1000,
      ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
    }));
    const keys = (listed.Contents ?? []).map((o) => o.Key).filter(Boolean) as string[];
    if (keys.length) {
      const result = await s3.send(new DeleteObjectsCommand({
        Bucket: bucket, Delete: { Objects: keys.map((Key) => ({ Key })) },
      }));
      if (result.Errors?.length) {
        throw new ApiError(502, 'Failed to delete watermarked copies from storage');
      }
    }
    continuationToken = listed.IsTruncated ? (listed.NextContinuationToken ?? undefined) : undefined;
  } while (continuationToken);
}

export interface UploadMediaResult {
  id: string;
  postId: string;
  url: string;
  storageKey: string;
  mimeType: string;
  width: number;
  height: number;
  size: number;
  sha256: string;
}

/**
 * Uploads a prediction image with full production-ready security validation.
 */
export async function uploadMedia(postId: string, file: File): Promise<UploadMediaResult> {
  // Ensure the prediction post exists first
  const post = await prisma.predictionPost.findUnique({ where: { id: postId } });
  if (!post) {
    throw new ApiError(404, 'Prediction post not found.');
  }

  const rawBuffer = Buffer.from(await file.arrayBuffer());
  const sanitized = await sanitizeAndValidateImage(rawBuffer, file.type);

  // Generate cryptographically random storage filename to prevent path traversal
  const randomFileName = `${crypto.randomUUID()}.${sanitized.extension}`;
  const key = `predictions/${postId}/${randomFileName}`;

  // 1. Store sanitized file
  await saveToStorage(key, sanitized.buffer, sanitized.mimeType);

  // 2. Atomically create database record; cleanup file if DB operation fails
  try {
    const asset = await prisma.mediaAsset.create({
      data: {
        postId,
        storageKey: key,
        watermarkEnabled: true,
      },
    });

    return {
      id: asset.id,
      postId: asset.postId,
      url: `/api/media/${asset.id}/raw`,
      storageKey: asset.storageKey,
      mimeType: sanitized.mimeType,
      width: sanitized.width,
      height: sanitized.height,
      size: sanitized.buffer.length,
      sha256: sanitized.sha256,
    };
  } catch (dbErr) {
    await removeFromStorage(key).catch(() => {});
    throw dbErr;
  }
}

/**
 * Deletes a prediction image from both database and storage.
 */
export async function deleteMedia(postId: string, mediaId: string): Promise<void> {
  const asset = await prisma.mediaAsset.findFirst({
    where: { id: mediaId, postId },
  });
  if (!asset) {
    throw new ApiError(404, 'Image not found for this prediction post.');
  }

  await deleteScratchCopiesForSource(asset.storageKey);
  await removeFromStorage(asset.storageKey);
  await prisma.mediaAsset.delete({ where: { id: mediaId } });
}

/**
 * Retrieves signed URL or streaming access for viewer with access control and watermarking.
 */
export async function getSignedUrlForViewer(userId: string, mediaId: string): Promise<string> {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: mediaId } });
  if (!asset) throw new ApiError(404, 'Not found');

  const post = await prisma.predictionPost.findUniqueOrThrow({ where: { id: asset.postId } });
  const allowed = await canView(userId, post);
  if (!allowed) throw new ApiError(403, 'Not entitled to view this content');

  if (!isS3Configured()) {
    assertStorageConfigured();
    // Local development/test only: authenticated API proxy URL. The raw
    // route serves the per-viewer watermarked copy, never the original.
    return `/api/media/${asset.id}/raw`;
  }

  const s3 = getS3Client();
  const bucket = process.env.S3_BUCKET!;
  if (!asset.watermarkEnabled) {
    return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: asset.storageKey }), {
      expiresIn: SIGNED_URL_TTL,
    });
  }

  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.deletedAt) throw new ApiError(403, 'Account has been deactivated');
  const watermarkedKey = await buildWatermarkedCopy(asset.storageKey, user.email);
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: watermarkedKey }), {
    expiresIn: SIGNED_URL_TTL,
  });
}

async function watermarkBuffer(buffer: Buffer, watermarkText: string): Promise<Buffer> {
  const svg = `<svg><text x="10" y="30" font-size="18" fill="white" fill-opacity="0.7">${escapeXml(
    watermarkText,
  )}</text></svg>`;
  return sharp(buffer)
    .composite([{ input: Buffer.from(svg), gravity: 'southeast' }])
    .jpeg()
    .toBuffer();
}

/**
 * Buffer for the authenticated media proxy. Entitlement is re-checked
 * server-side and ordinary viewers only ever receive their own
 * email-watermarked copy when watermarking is enabled — the clean original
 * is never served through the proxy (previously /raw bypassed the
 * watermark entirely). Admins/superadmins may view the original.
 */
export async function getViewerMediaBuffer(
  userId: string,
  mediaId: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: mediaId } });
  if (!asset) throw new ApiError(404, 'Not found');
  const post = await prisma.predictionPost.findUnique({ where: { id: asset.postId } });
  if (!post) throw new ApiError(404, 'Not found');
  const allowed = await canView(userId, post);
  if (!allowed) throw new ApiError(403, 'Not authorized to view this media');

  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.deletedAt) throw new ApiError(403, 'Account has been deactivated');

  const isAdmin = user.role === 'admin' || user.role === 'superadmin';
  if (!asset.watermarkEnabled || isAdmin) {
    return getMediaBuffer(mediaId);
  }

  if (isS3Configured()) {
    const watermarkedKey = await buildWatermarkedCopy(asset.storageKey, user.email);
    const s3 = getS3Client();
    const bucket = process.env.S3_BUCKET!;
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: watermarkedKey }));
    const buffer = await streamToBuffer(res.Body as NodeJS.ReadableStream);
    return { buffer, mimeType: 'image/jpeg' };
  }

  assertStorageConfigured();
  const { buffer } = await getMediaBuffer(mediaId);
  return { buffer: await watermarkBuffer(buffer, user.email), mimeType: 'image/jpeg' };
}

/**
 * Retrieves raw image buffer for authenticated proxy serving
 */
export async function getMediaBuffer(mediaId: string): Promise<{ buffer: Buffer; mimeType: string }> {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: mediaId } });
  if (!asset) throw new ApiError(404, 'Not found');

  if (isS3Configured()) {
    const s3 = getS3Client();
    const bucket = process.env.S3_BUCKET!;
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: asset.storageKey }));
    const buffer = await streamToBuffer(res.Body as NodeJS.ReadableStream);
    const mimeType = asset.storageKey.endsWith('.png') ? 'image/png' : 'image/jpeg';
    return { buffer, mimeType };
  } else {
    assertStorageConfigured();
    const filePath = resolveLocalStoragePath(asset.storageKey);
    const buffer = await fs.readFile(filePath);
    const mimeType = asset.storageKey.endsWith('.png') ? 'image/png' : 'image/jpeg';
    return { buffer, mimeType };
  }
}

/**
 * Deletes any existing scratch objects for the same source key prefix before
 * a new watermarked copy is created. This bounds scratch-object accumulation
 * to at most one object per source key at any time. Permanent uploads under
 * the `predictions/` prefix are never touched. Idempotent: missing objects
 * and empty listings are handled gracefully.
 *
 * Pagination: ListObjectsV2 returns at most MaxKeys (1000) objects per
 * response. If IsTruncated is true, we continue listing with the
 * NextContinuationToken until all matching objects are deleted.
 *
 * Partial failure: If a batch delete fails partway, the remaining objects
 * will be cleaned up on the next invocation of this function (opportunistic
 * cleanup, supplemented by S3 lifecycle expiration for eventual cleanup).
 */
async function cleanupExistingScratchCopies(sourceKey: string, identityHash: string): Promise<void> {
  if (!isS3Configured()) return;
  const s3 = getS3Client();
  const bucket = process.env.S3_BUCKET!;
  // Identity-scoped prefix (P2-01): cleanup only ever touches this
  // viewer's own scratch copies, never another viewer's.
  const prefix = scratchObjectPrefix(sourceKey, identityHash);
  const minAgeMs = SCRATCH_OBJECT_MIN_AGE_SECONDS * 1000;
  const now = Date.now();

  let continuationToken: string | undefined;

  try {
    // Loop over paginated listings to handle more than MaxKeys objects.
    do {
      const listed = await s3.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          MaxKeys: 1000,
          ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
        }),
      );
      // Only delete objects older than the minimum age. This protects against
      // a race where a concurrent request's cleanup deletes a scratch object
      // that this request just created between its own cleanup and PutObjectCommand.
      const objects = (listed.Contents ?? []).filter((obj) => {
        if (!obj.Key) return false;
        if (!obj.LastModified) return true; // No timestamp — safe to delete
        return now - obj.LastModified.getTime() > minAgeMs;
      });
      const keys = objects.map((obj) => obj.Key);
      if (keys.length === 0) {
        if (!listed.IsTruncated) return;
        continuationToken = listed.NextContinuationToken ?? undefined;
        continue;
      }

      // S3 DeleteObjects supports up to 1000 keys per request. Delete in
      // batches to stay within the limit.
      for (let i = 0; i < keys.length; i += 1000) {
        const batch = keys.slice(i, i + 1000);
        const result = await s3.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: batch.map((Key) => ({ Key })) },
          }),
        );
        if (result.Errors?.length) {
          console.error('Scratch cleanup partial failure:', result.Errors.length, 'objects');
        }
      }

      continuationToken = listed.IsTruncated
        ? (listed.NextContinuationToken ?? undefined)
        : undefined;
    } while (continuationToken);
  } catch (_err) {
    console.error('Failed to cleanup existing scratch copies:', _err);
  }
}

export async function buildWatermarkedCopy(sourceKey: string, watermarkText: string): Promise<string> {
  // Scope lock, cleanup, reuse and the destination key to this viewer's
  // watermark identity (P2-01). Different viewers of the same source get
  // independent locks and scratch objects; a viewer can only ever reuse
  // their own watermarked copy.
  const identityHash = watermarkIdentityHash(watermarkText);
  // Acquire a distributed per-source-and-viewer lock so concurrent requests
  // for the same source key and viewer serialise their cleanup+generate
  // sequence and do not create duplicate scratch objects. Fail-closed if
  // Redis is unavailable: proceeding without a lock would recreate the
  // concurrency race.
  const lock = await acquireScratchLock(sourceKey, identityHash);
  try {
    // Remove this viewer's scratch objects left over from previous views of
    // this source so accumulation stays bounded per source key and viewer.
    await cleanupExistingScratchCopies(sourceKey, identityHash);

    // Reuse a fresh scratch object if one exists (created by a concurrent
    // request while we were waiting for the lock). This prevents duplicate
    // scratch objects under concurrency: the second request reuses the first
    // request's freshly generated object instead of creating its own.
    const existingKey = await findExistingScratchObject(sourceKey, identityHash);
    if (existingKey) {
      return existingKey;
    }

    // Abort if the lock was lost before processing began.
    if (!lock.held) {
      throw new Error(
        `Scratch lock lost for ${sourceKey} before processing — aborting to prevent duplicate scratch object.`,
      );
    }

    const s3 = getS3Client();
    const bucket = process.env.S3_BUCKET!;
    const original = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: sourceKey }));
    const buffer = await streamToBuffer(original.Body as NodeJS.ReadableStream);

    const watermarked = await watermarkBuffer(buffer, watermarkText);

    const destKey = `${scratchObjectPrefix(sourceKey, identityHash)}${Date.now()}-${crypto.randomUUID()}.jpg`;

    // Abort if ownership was lost during Sharp processing. Do not persist the
    // scratch object if we no longer hold the lock.
    if (!lock.held) {
      throw new Error(
        `Scratch lock lost for ${sourceKey} during processing — aborting to prevent duplicate scratch object.`,
      );
    }

    // Persist via saveToStorage which supports both S3 and local filesystem.
    // The exact destKey is recorded so cleanup only ever removes our own object.
    await saveToStorage(destKey, watermarked, 'image/jpeg');

    // Post-persistence ownership verification. Actively verify we still own
    // the lock via atomic compare-and-extend (Lua). This catches ownership
    // loss that happened during the upload but before the next renewal
    // interval fired. We only delete destKey (our own object), never another
    // worker's object.
    const stillOwns = await renewScratchLock(sourceKey, lock.token, identityHash);
    if (!stillOwns) {
      await removeFromStorage(destKey);
      throw new Error(
        `Scratch lock lost for ${sourceKey} during upload — scratch object cleaned up.`,
      );
    }

    return destKey;
  } finally {
    await lock.release();
  }
}

function escapeXml(input: string) {
  return input.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
