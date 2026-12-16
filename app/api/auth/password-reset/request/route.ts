import { NextRequest, NextResponse } from 'next/server';
import { requireSameOrigin } from '@/lib/csrf';
import { prisma } from '@/lib/prisma';
import { sendPasswordResetEmail, getAppUrl } from '@/lib/email';
import { checkRateLimit, authLimiter, getClientIp, normalizeIdentifier } from '@/lib/ratelimit';
import { errorResponse } from '@/lib/rbac';
import { writeAudit } from '@/lib/audit';
import crypto from 'crypto';

export const runtime = 'nodejs';
const TOKEN_TTL_MINUTES = 30;

export async function POST(req: NextRequest) {
  try {
    requireSameOrigin(req);
    const ip = getClientIp(req);
    const { email } = await req.json();

    const normalizedEmail = email ? email.trim().toLowerCase() : null;
    const emailIdentifier = normalizedEmail ? normalizeIdentifier('email', normalizedEmail) : `ip:${ip}`;

    // Fail-closed dual rate limiting on password reset request
    const allowed = await checkRateLimit(authLimiter, [ip, emailIdentifier]);
    if (!allowed) {
      return NextResponse.json({ error: 'Too many attempts, try again shortly' }, { status: 429 });
    }

    const user = normalizedEmail ? await prisma.user.findUnique({ where: { email: normalizedEmail } }) : null;
    if (user?.deletedAt) {
      await writeAudit({
        action: 'auth.password_reset_soft_deleted',
        metadata: { ip, emailNormalized: normalizedEmail },
      });
    }

    await writeAudit({
      actorId: user?.id ?? null,
      action: 'auth.password_reset_requested',
      metadata: { ip, emailNormalized: normalizedEmail },
    });

    // Always return the same generic response whether or not the account
    // exists — a different response here is a classic account-enumeration leak.
    const genericResponse = NextResponse.json({
      message: 'If an account exists for that email, a reset link has been sent.',
    });

    if (!user || user.deletedAt) return genericResponse;

    // Invalidate any existing unexpired reset tokens for this account so only
    // the most recently requested token remains valid.
    await prisma.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

    await prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash, expiresAt: new Date(Date.now() + TOKEN_TTL_MINUTES * 60 * 1000) },
    });

    const resetUrl = `${getAppUrl()}/reset-password?token=${rawToken}`;

    try {
      await sendPasswordResetEmail(user.email, resetUrl, TOKEN_TTL_MINUTES);
    } catch (emailErr) {
      console.error('Failed to send password reset email', emailErr);
    }

    return genericResponse;
  } catch (err) {
    return errorResponse(err);
  }
}
