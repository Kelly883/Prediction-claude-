import { NextRequest, NextResponse } from 'next/server';
import { verifyRefreshToken } from '@/lib/auth';
import { consumeRefreshJti } from '@/lib/refresh-jti';
import { errorResponse, ApiError } from '@/lib/rbac';
import { getClientIp } from '@/lib/ratelimit';
import { writeAudit } from '@/lib/audit';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);

    // Single-device logout: consume only this device's refresh-token JTI so
    // it cannot be reused, then delete the session cookies. We deliberately
    // do NOT increment the account-wide tokenVersion — other devices' refresh
    // tokens (different JTI, same tv) remain valid. Only the JTI presented in
    // this request is revoked.
    const refreshToken = req.cookies.get('refresh_token')?.value;
    if (refreshToken) {
      const payload = await verifyRefreshToken(refreshToken);
      if (payload?.sub && payload.jti) {
        const consumed = await consumeRefreshJti(payload.jti);
        if (!consumed) {
          throw new ApiError(500, 'Failed to revoke refresh token — logout aborted');
        }
      }
    }

    await writeAudit({
      action: 'auth.logout',
      metadata: { reason: 'user_initiated', ip },
    });

    const res = NextResponse.json({ ok: true });
    res.cookies.delete({ name: 'access_token', path: '/', secure: true, sameSite: 'lax' });
    res.cookies.delete({ name: 'refresh_token', path: '/', secure: true, sameSite: 'lax' });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
