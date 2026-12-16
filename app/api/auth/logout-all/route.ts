import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, authLimiter, getClientIp } from '@/lib/ratelimit';
import { verifyRefreshToken } from '@/lib/auth';
import { consumeRefreshJti } from '@/lib/refresh-jti';
import { prisma } from '@/lib/prisma';
import { requireUser, errorResponse } from '@/lib/rbac';
import { requireSameOrigin, requireCsrf } from '@/lib/csrf';
import { writeAudit } from '@/lib/audit';

export const runtime = 'nodejs';

/**
 * C-05 accepted risk: Non-atomicity between Redis JTI consumption and
 * Postgres tokenVersion increment.
 *
 * The current refresh token's JTI is consumed in Redis (consumeRefreshJti)
 * before tokenVersion is incremented in Postgres. These two stores do not
 * share a distributed transaction, so a failure between them can leave:
 *   - JTI consumed but tokenVersion not incremented: the current token is
 *     single-use-revoked, but other outstanding tokens remain valid until
 *     their natural expiry. No token is wrongly accepted.
 *   - tokenVersion incremented but JTI not consumed: all tokens are
 *     invalidated (safe), but the current token's JTI remains unconsumed
 *     until its TTL expires. No token is wrongly accepted.
 *
 * Both failure modes are fail-closed: no outstanding refresh token is wrongly
 * accepted after logout-all. A distributed transaction (e.g. saga/outbox)
 * was not added because the failure window is bounded by Redis JTI TTL and
 * the impact is limited to a single token's replay tolerance, not a global
 * bypass.
 */
export async function POST(req: NextRequest) {
  try {
    requireSameOrigin(req);
    requireCsrf(req);
    const user = await requireUser(req);
    const ip = getClientIp(req);
    if (!(await checkRateLimit(authLimiter, [ip, `user:${user.sub}`]))) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }

    // Revoke the current refresh token's JTI so it cannot be replayed after
    // logout-all, then invalidate all outstanding refresh tokens for this
    // account by incrementing tokenVersion.
    const refreshToken = req.cookies.get('refresh_token')?.value;
    if (refreshToken) {
      const payload = await verifyRefreshToken(refreshToken);
      // Only consume a JTI belonging to the authenticated account; a
      // mismatched refresh cookie must not revoke another account.
      if (payload?.sub === user.sub && payload.jti) {
        // Fail closed: if the JTI cannot be consumed (Redis down or already
        // consumed), report failure and do not claim sessions were revoked.
        const consumed = await consumeRefreshJti(payload.jti);
        if (!consumed) {
          const res = NextResponse.json({ error: 'Logout failed, please try again' }, { status: 500 });
          res.cookies.delete('access_token');
          res.cookies.delete('refresh_token');
          return res;
        }
      }
    }
    // Always revoke all sessions for the authenticated account, even when
    // no refresh cookie is present.
    await prisma.user.update({
      where: { id: user.sub },
      data: { tokenVersion: { increment: 1 } },
    });

    await prisma.userSession.deleteMany({ where: { userId: user.sub } });

    await writeAudit({
      actorId: user.sub,
      action: 'auth.logout_all',
      metadata: { revokedSessions: true },
    });

    const res = NextResponse.json({ ok: true });
    res.cookies.delete('access_token');
    res.cookies.delete('refresh_token');
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
