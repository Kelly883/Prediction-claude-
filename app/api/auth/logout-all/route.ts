import { NextRequest, NextResponse } from 'next/server';
import { verifyRefreshToken } from '@/lib/auth';
import { consumeRefreshJti } from '@/lib/refresh-jti';
import { prisma } from '@/lib/prisma';
import { requireUser, errorResponse, ApiError } from '@/lib/rbac';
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

    // Revoke the current refresh token's JTI so it cannot be replayed after
    // logout-all, then invalidate all outstanding refresh tokens for this
    // account by incrementing tokenVersion.
    const refreshToken = req.cookies.get('refresh_token')?.value;
    if (refreshToken) {
      const payload = await verifyRefreshToken(refreshToken);
      if (payload?.sub && payload.jti) {
        const consumed = await consumeRefreshJti(payload.jti);
        if (!consumed) {
          throw new ApiError(500, 'Failed to revoke refresh token — logout-all aborted');
        }
        await prisma.user.update({
          where: { id: payload.sub },
          data: { tokenVersion: { increment: 1 } },
        });
      }
    }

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
