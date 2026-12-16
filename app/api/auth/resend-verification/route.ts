import crypto from 'crypto';
import { requireSameOrigin } from '@/lib/csrf';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { sendVerificationEmail, getAppUrl } from '@/lib/emails';
import { checkRateLimit, authLimiter, getClientIp, normalizeIdentifier } from '@/lib/ratelimit';
import { errorResponse } from '@/lib/rbac';
import { writeAudit } from '@/lib/audit';

export const runtime = 'nodejs';
const TOKEN_TTL_HOURS = 24;

export async function POST(req: NextRequest) {
  try {
    requireSameOrigin(req);
    const { email } = await req.json();

    const ip = getClientIp(req);
    const normalizedEmail = email ? email.trim().toLowerCase() : '';
    const emailIdentifier = normalizedEmail ? normalizeIdentifier('email', normalizedEmail) : `ip:${ip}`;

    const allowed = await checkRateLimit(authLimiter, [ip, emailIdentifier]);
    if (!allowed) {
      return NextResponse.json({ error: 'Too many attempts, try again shortly' }, { status: 429 });
    }

    // Always report the same outcome. Distinguishing "sent" from "not sent"
    // (e.g. account missing or already verified) turns this endpoint into an
    // account-enumeration oracle. The UI still gets a success signal so it can
    // show "check your inbox"; the real send result is only recorded in the
    // internal audit trail.
    const genericResponse = (extra: Record<string, unknown> = {}) => NextResponse.json({
      message: "If an account exists for that email and isn't already verified, a new verification link has been sent.",
      emailSent: true,
      ...extra,
    });

    const user = normalizedEmail ? await prisma.user.findUnique({ where: { email: normalizedEmail } }) : null;
    if (!user || user.deletedAt || user.emailVerifiedAt) {
      return genericResponse();
    }

    let emailSent = false;
    await prisma.$transaction(async (db) => {
      await db.emailVerificationToken.updateMany({
        where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

      await db.emailVerificationToken.create({
        data: { userId: user.id, tokenHash, expiresAt: new Date(Date.now() + TOKEN_TTL_HOURS * 60 * 60 * 1000) },
      });

      const verificationUrl = `${getAppUrl()}/verify-email?token=${rawToken}`;
      try {
        await sendVerificationEmail(user.email, verificationUrl);
        emailSent = true;
      } catch (emailErr) {
        // Never surface the raw verification URL/token in an API response
        // (the previous dev-mode branch returned it to the caller); the
        // link is delivered only via the mailbox. Log the failure server-side.
        console.error('Failed to send verification email', emailErr);
      }
    });

    await writeAudit({
      action: 'auth.email_verification_resent',
      targetId: user.id,
      metadata: { email: normalizedEmail, emailSent },
    });

    return genericResponse();
  } catch (err) {
    return errorResponse(err);
  }
}
