import { Ratelimit } from '@upstash/ratelimit';
import { NextRequest } from 'next/server';
import { redis } from './redis';
import { ApiError } from './rbac';

export type RateLimitPolicy = 'AUTH' | 'PAYMENT' | 'ADMIN' | 'PUBLIC' | 'BOOTSTRAP' | 'BOOTSTRAP_VERIFY';

export interface RateLimitOptions {
  failClosed?: boolean;
}

// 1. AUTH policy: 5 requests per 60s, strictly fail-closed
export const authLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(5, '60 s'),
  prefix: 'rl:auth',
});
(authLimiter as any).policy = 'AUTH';
(authLimiter as any).failClosed = true;

// 2. PAYMENT policy: 10 requests per 60s, strictly fail-closed
export const paymentLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(10, '60 s'),
  prefix: 'rl:payment',
});
(paymentLimiter as any).policy = 'PAYMENT';
(paymentLimiter as any).failClosed = true;

// 3. ADMIN policy: 10 requests per 60s, strictly fail-closed
export const adminLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(10, '60 s'),
  prefix: 'rl:admin',
});
(adminLimiter as any).policy = 'ADMIN';
(adminLimiter as any).failClosed = true;

export const csvUploadLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(10, '60 s'),
  prefix: 'rl:csv',
});
(csvUploadLimiter as any).policy = 'ADMIN';
(csvUploadLimiter as any).failClosed = true;

// 4. PUBLIC policy: 100 requests per 60s, fail-open for unauthenticated public browsing
export const publicLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(100, '60 s'),
  prefix: 'rl:public',
});
(publicLimiter as any).policy = 'PUBLIC';
(publicLimiter as any).failClosed = false;

// 5. BOOTSTRAP policy: 3 requests per 300s, strictly fail-closed (one-time superadmin setup)
export const bootstrapLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(3, '300 s'),
  prefix: 'rl:bootstrap',
});
(bootstrapLimiter as any).policy = 'BOOTSTRAP';
(bootstrapLimiter as any).failClosed = true;

// 6. BOOTSTRAP_VERIFY policy: 5 requests per 300s, strictly fail-closed (superadmin 2FA verification)
// Separate from bootstrapLimiter so setup and verify don't compete for the same bucket.
export const bootstrapVerifyLimiter = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(5, '300 s'),
  prefix: 'rl:bootstrap-verify',
});
(bootstrapVerifyLimiter as any).policy = 'BOOTSTRAP';
(bootstrapVerifyLimiter as any).failClosed = true;

// Alias for backwards compatibility
export const defaultLimiter = publicLimiter;

export const POLICY_LIMITERS: Record<RateLimitPolicy, { limiter: Ratelimit; failClosed: boolean }> = {
  AUTH: { limiter: authLimiter, failClosed: true },
  PAYMENT: { limiter: paymentLimiter, failClosed: true },
  ADMIN: { limiter: adminLimiter, failClosed: true },
  PUBLIC: { limiter: publicLimiter, failClosed: false },
  BOOTSTRAP: { limiter: bootstrapLimiter, failClosed: true },
  BOOTSTRAP_VERIFY: { limiter: bootstrapVerifyLimiter, failClosed: true },
};

/**
 * Trust boundary for client IP extraction.
 *
 * This application is deployed on Vercel, which is a trusted reverse proxy.
 * Vercel terminates incoming requests, strips client-supplied forwarding
 * headers, and injects its own sanitized X-Forwarded-For header. The first IP
 * in X-Forwarded-For is therefore the actual client IP as observed by
 * Vercel's edge.
 *
 * Platform detection: Vercel sets the VERCEL environment variable
 * automatically (VERCEL=1). This is not a user-configurable trust boundary —
 * it is detection of the actual deployment platform. When not running on
 * Vercel (e.g. local development or a non-Vercel deployment), client-supplied
 * forwarding headers are NOT trusted, and the function falls back to
 * 127.0.0.1.
 *
 * Trust policy:
 * - On Vercel: only X-Forwarded-For is trusted. X-Real-IP and
 *   CF-Connecting-IP are never trusted, even as fallbacks — Vercel does not
 *   guarantee they are sanitized, and CF-Connecting-IP is a Cloudflare header
 *   not relevant to a Vercel request path.
 * - Off Vercel: no client-supplied forwarding header is trusted. Per-client
 *   IP rate limiting intentionally degrades to a single shared bucket
 *   (127.0.0.1) rather than allowing IP spoofing.
 *
 * Deployments outside Vercel must place this application behind a separately
 * configured trusted reverse proxy that sanitizes forwarding headers. Without
 * such a proxy, all direct-access requests share one rate-limit bucket: one
 * user can exhaust the bucket for every other user. This is a documented
 * operational risk, not a bypass.
 */
const IS_TRUSTED_PROXY = process.env.VERCEL === '1';

/**
 * Extracts a trustworthy client IP address from the request.
 *
 * When running on Vercel (trusted proxy), only X-Forwarded-For is read. Its
 * first address is returned if valid. X-Real-IP and CF-Connecting-IP are
 * never consulted — they are not part of the verified Vercel header contract
 * and can be forged by an attacker to select their own rate-limit identity.
 *
 * When NOT running on Vercel, client-supplied forwarding headers are never
 * trusted. The function falls back to 127.0.0.1, which collapses all
 * direct-access requests into one rate-limit bucket. This is a documented
 * safe fallback: IP spoofing is preferable to rate-limit bypass.
 *
 * Fail-closed behavior of checkRateLimit() is unaffected: if Redis is
 * unavailable, security-critical limiters still throw 503 regardless of the
 * IP extraction result.
 */
export function getClientIp(req: NextRequest): string {
  if (IS_TRUSTED_PROXY) {
    // Behind Vercel's trusted proxy: only X-Forwarded-For is trusted.
    const forwarded = req.headers.get('x-forwarded-for');
    if (forwarded) {
      const rawIp = forwarded.split(',')[0].trim();
      if (isValidIp(rawIp)) {
        return rawIp;
      }
    }
    // Absent or invalid X-Forwarded-For: do NOT fall back to
    // X-Real-IP or CF-Connecting-IP.
  }

  // Not behind a trusted proxy, or X-Forwarded-For was absent/invalid:
  // do not trust client-supplied headers.
  // Documented safe fallback — all direct-access requests share one bucket.
  return '127.0.0.1';
}

function isValidIp(ip: string): boolean {
  if (!ip || typeof ip !== 'string') return false;
  // Basic IPv4 pattern
  const ipv4Regex = /^(?:(?:25[0-5]|2[0-4]\d|[01]?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d?\d)$/;
  // Basic IPv6 pattern
  const ipv6Regex = /^([0-9a-fA-F]{1,4}:){1,7}[0-9a-fA-F]{1,4}$|^::1$|^::$/;
  return ipv4Regex.test(ip) || ipv6Regex.test(ip);
}

/**
 * Normalizes email or account identifier to prevent casing/whitespace evasion.
 */
export function normalizeIdentifier(type: 'email' | 'user' | 'ip', value: string): string {
  if (!value) return `${type}:unknown`;
  if (type === 'email') {
    return `email:${value.trim().toLowerCase()}`;
  }
  if (type === 'user') {
    return `user:${value.trim()}`;
  }
  return `ip:${value.trim()}`;
}

/**
 * Checks rate limit for one or multiple identifiers.
 *
 * Fail-Closed Behavior for Security-Critical Endpoints:
 * - If policy / limiter is fail-closed (e.g. AUTH, PAYMENT, ADMIN) and Redis throws,
 *   this function throws an ApiError(503, 'Security service temporarily unavailable. Please try again shortly.')
 * - For harmless public endpoints (PUBLIC / defaultLimiter), it catches and returns true (fails open).
 */
export async function checkRateLimit(
  limiterOrPolicy: Ratelimit | RateLimitPolicy,
  identifier: string | string[],
  options?: RateLimitOptions,
): Promise<boolean> {
  let limiter: Ratelimit;
  let failClosed: boolean;

  if (typeof limiterOrPolicy === 'string') {
    const config = POLICY_LIMITERS[limiterOrPolicy] || POLICY_LIMITERS.PUBLIC;
    limiter = config.limiter;
    failClosed = options?.failClosed ?? config.failClosed;
  } else {
    limiter = limiterOrPolicy;
    failClosed = options?.failClosed ?? (limiter as any)?.failClosed ?? false;
  }

  const ids = Array.isArray(identifier) ? identifier : [identifier];

  try {
    for (const id of ids) {
      const { success } = await limiter.limit(id);
      if (!success) {
        return false;
      }
    }
    return true;
  } catch (err) {
    if (failClosed) {
      console.error('Rate limiter unavailable for security-critical route, failing closed (503):', err);
      throw new ApiError(503, 'Security service temporarily unavailable. Please try again shortly.');
    }
    console.error('Rate limiter unavailable, failing open (request allowed):', err);
    return true;
  }
}
