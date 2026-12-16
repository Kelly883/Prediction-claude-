import { NextRequest, NextResponse } from 'next/server';
import { requireSameOrigin } from '@/lib/csrf';
import { prisma } from '@/lib/prisma';
import { issueAccessToken, issueRefreshToken, issueTwoFactorChallengeToken, cookieOptions } from '@/lib/auth';
import { verifyPassword, verifyPasswordDummy, hashPassword } from '@/lib/password';
import { checkRateLimit, authLimiter, getClientIp, normalizeIdentifier } from '@/lib/ratelimit';
import { errorResponse, ApiError } from '@/lib/rbac';
import { touchSession, getDistinctDeviceCount, isAnomalous } from '@/lib/sessions';
import { LoginSchema } from '@/lib/schemas';
import { writeAudit } from '@/lib/audit';
import { getRequestId } from '@/lib/request-id';
import { sendVerificationEmail, getAppUrl } from '@/lib/emails';
import crypto from 'crypto';

export const runtime = 'nodejs';

const PASSWORD_REHASH_COST = 12;
const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MINUTES = 30;

function isLocked(lockedUntil: Date | null): boolean {
  if (!lockedUntil) return false;
  return lockedUntil > new Date();
}

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    requireSameOrigin(req);
    const rawBody = await req.json();
    const { email, password } = LoginSchema.parse(rawBody);

    const normalizedEmail = email.trim().toLowerCase();
    const ip = getClientIp(req);
    const emailIdentifier = normalizeIdentifier('email', normalizedEmail);

    // Dual rate-limiting: Rate limits both the client IP and the normalized email/account
    // to prevent distributed credential stuffing and IP rotation attacks.
    // Auth limiter is strictly fail-closed (returns 503 if Redis is unreachable).
    const allowed = await checkRateLimit(authLimiter, [ip, emailIdentifier]);
    if (!allowed) {
      return withRequestId(req, NextResponse.json({ error: 'Too many attempts, try again shortly' }, { status: 429 }));
    }

    const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

    const passwordValid = user
      ? await verifyPassword(password, user.passwordHash)
      : await verifyPasswordDummy(password);
    if (!user || !passwordValid) {
      if (user) {
        // Atomic increment so concurrent attempts cannot under-count and
        // slip past the lockout threshold.
        const updated = await prisma.user.update({
          where: { id: user.id },
          data: { failedLoginAttempts: { increment: 1 } },
          select: { failedLoginAttempts: true },
        });
        if (updated.failedLoginAttempts >= MAX_FAILED_LOGIN_ATTEMPTS) {
          await prisma.user.update({
            where: { id: user.id },
            data: { lockedUntil: new Date(Date.now() + LOCKOUT_DURATION_MINUTES * 60 * 1000) },
          });
        }
      }

      await writeAudit({
        actorId: user?.id ?? null,
        action: 'auth.login_failure',
        metadata: { requestId, ip, emailNormalized: normalizedEmail },
      });
      throw new ApiError(401, 'Invalid credentials');
    }

    // Deleted/locked state is revealed only after a correct password, so
    // unauthenticated callers cannot enumerate account state.
    if (user.deletedAt) {
      await writeAudit({ actorId: user.id, action: 'auth.login_soft_deleted', metadata: { requestId, ip, emailNormalized: normalizedEmail } });
      throw new ApiError(403, 'Account has been deactivated');
    }
    if (isLocked(user.lockedUntil)) {
      await writeAudit({ actorId: user.id, action: 'auth.login_locked', metadata: { requestId, ip, emailNormalized: normalizedEmail, lockedUntil: user.lockedUntil?.toISOString() } });
      return withRequestId(req, NextResponse.json(
        { error: 'Account locked due to too many failed attempts. Try again later.' },
        { status: 403 }
      ));
    }

    // Reset lockout state on successful authentication
    await prisma.user.update({
      where: { id: user.id },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });

    // 2FA is checked BEFORE the unverified-email branch: previously an
    // account with 2FA enabled but emailVerifiedAt=null (e.g. admin-created
    // accounts) received a full session with the password alone.
    if (user.twoFactorEnabled) {
      const challengeToken = await issueTwoFactorChallengeToken(user.id);
      return withRequestId(req, NextResponse.json({ requiresTwoFactor: true, challengeToken }));
    }

    if (!user.emailVerifiedAt) {
      await writeAudit({
        actorId: user.id,
        action: 'auth.login_unverified_email',
        metadata: { requestId, ip, emailNormalized: normalizedEmail },
      });

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

      let verificationEmailSent = false;
      try {
        await prisma.$transaction(async (db) => {
          await db.emailVerificationToken.updateMany({
            where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
            data: { usedAt: new Date() },
          });
          await db.emailVerificationToken.create({
            data: { userId: user.id, tokenHash, expiresAt },
          });
        });

        const verificationUrl = `${getAppUrl()}/verify-email?token=${rawToken}`;
        await sendVerificationEmail(user.email, verificationUrl);
        verificationEmailSent = true;
      } catch (emailErr) {
        console.error('Failed to send verification email on login', emailErr);
      }

      // No session is issued until the email is verified: an unverified
      // account previously received full access/refresh tokens.
      return withRequestId(req, NextResponse.json({
        emailVerified: false,
        requiresEmailVerification: true,
        verificationEmailSent,
        message: 'Please verify your email before logging in. A verification link has been sent.',
      }));
    }

    // Password rehash: if the stored hash was created with a lower cost factor,
    // rehash with the current default so that password security improves over time
    // without forcing a reset.
    const hashCostMatch = user.passwordHash.match(/\$(\d+)\$/);
    const hashCost = hashCostMatch ? parseInt(hashCostMatch[1], 10) : 0;

    if (hashCost < PASSWORD_REHASH_COST) {
      const newHash = await hashPassword(password);
      await prisma.user.update({ where: { id: user.id }, data: { passwordHash: newHash } });
    }

    const accessToken = await issueAccessToken({ sub: user.id, role: user.role, tv: user.tokenVersion });
    const refreshToken = await issueRefreshToken(user.id, user.tokenVersion);

    await touchSession(user.id, req);

    const deviceCount = await getDistinctDeviceCount(user.id);
    const existingSessions = await prisma.userSession.findMany({ where: { userId: user.id } });
    const isNewDevice = deviceCount === 1 && existingSessions.length <= 1;

    if (await isAnomalous(user.id)) {
      await writeAudit({
        actorId: user.id,
        action: 'auth.suspicious_login',
        metadata: { requestId, ip, reason: 'device_anomaly_threshold_reached', distinctDevices: deviceCount },
      });
    }

    if (isNewDevice) {
      await writeAudit({
        actorId: user.id,
        action: 'auth.new_device_login',
        metadata: { requestId, ip },
      });
    }

    if (user.role === 'admin') {
      await writeAudit({
        actorId: user.id,
        action: 'auth.admin_login',
        metadata: { requestId, ip, distinctDevices: deviceCount },
      });
    }

    const res = withRequestId(req, NextResponse.json({ id: user.id, email: user.email, role: user.role, emailVerified: !!user.emailVerifiedAt }));
    res.cookies.set('access_token', accessToken, cookieOptions(15 * 60));
    res.cookies.set('refresh_token', refreshToken, cookieOptions(7 * 24 * 60 * 60));
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}

function withRequestId(req: NextRequest, res: NextResponse): NextResponse {
  const requestId = getRequestId(req);
  res.headers.set('x-request-id', requestId);
  return res;
}