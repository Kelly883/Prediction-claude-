import crypto from 'crypto';
import { requireSameOrigin } from '@/lib/csrf';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { hashPassword } from '@/lib/password';
import { checkRateLimit, authLimiter, getClientIp } from '@/lib/ratelimit';
import { errorResponse, ApiError } from '@/lib/rbac';
import { writeAudit } from '@/lib/audit';
import { PasswordResetConfirmSchema } from '@/lib/schemas';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    requireSameOrigin(req);
    const ip = getClientIp(req);
    const { token, newPassword } = PasswordResetConfirmSchema.parse(await req.json());
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const emailIdentifier = `reset:${tokenHash}`;

    // Rate-limit by IP and by reset token (per-account attempt) to prevent
    // IP-rotation brute-force against a specific user's reset token.
    const allowed = await checkRateLimit(authLimiter, [ip, emailIdentifier]);
    if (!allowed) {
      return NextResponse.json({ error: 'Too many attempts, try again shortly' }, { status: 429 });
    }

    const record = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });

    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new ApiError(400, 'Reset link is invalid or has expired');
    }

    const account = await prisma.user.findUnique({ where: { id: record.userId }, select: { deletedAt: true } });
    if (!account || account.deletedAt) {
      throw new ApiError(400, 'Reset link is invalid or has expired');
    }

    const passwordHash = await hashPassword(newPassword);

    // ATOMIC TRANSACTION:
    // 1. Update passwordHash and increment tokenVersion (invalidating existing refresh tokens).
    // 2. Revoke all active user sessions across all devices.
    // 3. Mark the password reset token as used (only after password update succeeds).
    await prisma.$transaction(async (db) => {
      // Atomic single-use claim first: concurrent double-submit cannot both
      // succeed (previously check-then-update allowed both).
      const claimed = await db.passwordResetToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new ApiError(400, 'Reset link is invalid or has expired');
      }
      await db.user.update({
        where: { id: record.userId },
        data: {
          passwordHash,
          tokenVersion: { increment: 1 },
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      });
      await db.userSession.deleteMany({
        where: { userId: record.userId },
      });
    });

    await writeAudit({
      actorId: record.userId,
      action: 'auth.password_reset_confirmed',
      targetId: record.userId,
      metadata: { ip },
    });

    return NextResponse.json({ message: 'Password updated. You can now log in.' });
  } catch (err) {
    return errorResponse(err);
  }
}
