import { NextRequest, NextResponse } from 'next/server';
import { verifyRefreshToken } from '@/lib/auth';
import { consumeRefreshJti } from '@/lib/refresh-jti';
import { errorResponse } from '@/lib/rbac';
import { getClientIp, checkRateLimit, authLimiter } from '@/lib/ratelimit';
import { requireSameOrigin, requireCsrf } from '@/lib/csrf';
import { writeAudit } from '@/lib/audit';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    requireSameOrigin(req);
    requireCsrf(req);
    const ip = getClientIp(req);
    if (!(await checkRateLimit(authLimiter, [ip]))) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }

    // Single-device logout: consume only this device's refresh-token JTI so
    // it cannot be reused, then delete the session cookies. We deliberately
    // do NOT increment the account-wide tokenVersion — other devices' refresh
    // tokens (different JTI, same tv) remain valid. Only the JTI presented in
    // this request is revoked.
    const refreshToken = req.cookies.get('refresh_token')?.value;
    let actorId: string | null = null;
    if (refreshToken) {
      const payload = await verifyRefreshToken(refreshToken);
      if (payload?.sub && payload.jti) {
        actorId = payload.sub;
        // Fail closed on revocation failure, but still clear cookies so the
        // browser session ends even when Redis is unavailable.
        let consumed = false;
        try {
          consumed = await consumeRefreshJti(payload.jti);
        } catch {
          consumed = false;
        }
        if (!consumed) {
          const res = NextResponse.json({ error: 'Logout failed, please try again' }, { status: 500 });
          res.cookies.delete({ name: 'access_token', path: '/', secure: true, sameSite: 'lax' });
          res.cookies.delete({ name: 'refresh_token', path: '/', secure: true, sameSite: 'lax' });
          return res;
        }
      }
    }

    // Only audit authenticated logouts; unauthenticated calls must not be
    // able to flood the audit log.
    if (actorId) {
      await writeAudit({
        actorId,
        action: 'auth.logout',
        metadata: { reason: 'user_initiated', ip },
      });
    }

    const res = NextResponse.json({ ok: true });
    res.cookies.delete({ name: 'access_token', path: '/', secure: true, sameSite: 'lax' });
    res.cookies.delete({ name: 'refresh_token', path: '/', secure: true, sameSite: 'lax' });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
