import { SignJWT, jwtVerify } from 'jose';
import { getEnv } from '@/lib/env';

const encoder = new TextEncoder();

function getAccessSecret(): Uint8Array {
  const secret = getEnv().JWT_ACCESS_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('Missing or undersized JWT secret: JWT_ACCESS_SECRET. Set a value >= 32 characters.');
  }
  return encoder.encode(secret);
}

function getRefreshSecret(): Uint8Array {
  const secret = getEnv().JWT_REFRESH_SECRET;
  if (secret && secret === getEnv().JWT_ACCESS_SECRET) {
    throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different values.');
  }
  if (!secret || secret.length < 32) {
    throw new Error('Missing or undersized JWT secret: JWT_REFRESH_SECRET. Set a value >= 32 characters.');
  }
  return encoder.encode(secret);
}

export interface AccessTokenPayload {
  sub: string;
  role: 'admin' | 'user' | 'superadmin';
  /** tokenVersion at issuance; requireUser rejects stale versions. */
  tv?: number;
}

export interface RefreshTokenPayload {
  sub: string;
  tv?: number; // tokenVersion / session version
  jti?: string; // refresh token ID for rotation/reuse detection
}

// NOTE: refresh-token JTI rotation/reuse detection deliberately does NOT live
// here. This module is imported by middleware.ts on the Edge runtime, where
// there is no shared memory or Redis client — an in-process Set would give a
// false sense of security across serverless instances. Reuse detection now
// happens in the Node-runtime refresh route via lib/refresh-jti.ts (Redis,
// claim-on-consume semantics). verifyRefreshToken below only validates
// signature, expiry, and the `type` claim.

export async function issueAccessToken(payload: AccessTokenPayload): Promise<string> {
  // Explicit `type` claim: verifyAccessToken requires it, so a 2FA
  // challenge token (also signed with the access secret) or a refresh
  // token can never be substituted for an access token.
  return new SignJWT({ ...payload, type: 'access' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(getEnv().JWT_ACCESS_TTL)
    .sign(getAccessSecret());
}

export async function issueRefreshToken(userId: string, tokenVersion: number = 0): Promise<string> {
  const jti = generateJti();
  return new SignJWT({ sub: userId, type: 'refresh', tv: tokenVersion, jti })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(getEnv().JWT_REFRESH_TTL)
    .sign(getRefreshSecret());
}

function generateJti(): string {
  // Edge-safe: uses Web Crypto instead of Node's `crypto` module, which is
  // unavailable in the Edge Runtime where middleware.ts imports this file.
  const buf = new Uint8Array(16);
  if (!globalThis.crypto?.getRandomValues) {
    // Never fall back to Math.random() for a token identifier — a predictable
    // JTI would weaken refresh-reuse detection. All supported runtimes (Node,
    // Edge middleware) provide Web Crypto, so failing closed is safe.
    throw new Error('Secure random source unavailable for refresh token JTI');
  }
  globalThis.crypto.getRandomValues(buf);
  buf[6] = (buf[6] & 0x0f) | 0x40; // version 4
  buf[8] = (buf[8] & 0x3f) | 0x80; // variant 10xx
  const hex = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const VALID_ROLES = new Set(['admin', 'user', 'superadmin']);

export async function verifyAccessToken(token: string): Promise<AccessTokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getAccessSecret(), { algorithms: ['HS256'] });
    // Reject anything that is not an access token. In particular the 2FA
    // challenge token shares the access secret; without this check it was
    // accepted as a full session token, bypassing 2FA entirely.
    if (payload.type !== 'access') return null;
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    if (typeof payload.role !== 'string' || !VALID_ROLES.has(payload.role)) return null;
    return {
      sub: payload.sub,
      role: payload.role as 'admin' | 'user' | 'superadmin',
      tv: typeof payload.tv === 'number' ? payload.tv : undefined,
    };
  } catch {
    return null;
  }
}

export async function verifyRefreshToken(token: string): Promise<RefreshTokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getRefreshSecret(), { algorithms: ['HS256'] });
    if (payload.type !== 'refresh') return null;

    const jti = typeof payload.jti === 'string' ? payload.jti : undefined;

    return { sub: payload.sub as string, tv: typeof payload.tv === 'number' ? payload.tv : undefined, jti };
  } catch {
    return null;
  }
}

// Short-lived token identifying "this person passed step 1 (password) of
// login and now needs to complete step 2 (TOTP code)". Deliberately NOT an
// access token — it grants no API access on its own, only the ability to
// complete the second login step at /api/auth/2fa/login-verify.
export async function issueTwoFactorChallengeToken(userId: string): Promise<string> {
  return new SignJWT({ sub: userId, type: 'two_factor_challenge' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(getAccessSecret());
}

export async function verifyTwoFactorChallengeToken(token: string): Promise<{ sub: string } | null> {
  try {
    const { payload } = await jwtVerify(token, getAccessSecret(), { algorithms: ['HS256'] });
    if (payload.type !== 'two_factor_challenge') return null;
    return { sub: payload.sub as string };
  } catch {
    return null;
  }
}

// Cookie attributes matching design doc Section 7: HTTPOnly/Secure/SameSite.
// `secure: true` requires HTTPS, which Vercel provides by default in every
// environment (including preview deployments), so this is safe to hardcode.
export function cookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}
