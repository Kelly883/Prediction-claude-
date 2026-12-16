import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { errorResponse, requireCronSecret } from '@/lib/rbac';
import { getRequestId } from '@/lib/request-id';

export const runtime = 'nodejs';
export const maxDuration = 60;

const PASSWORD_RESET_TOKEN_RETENTION_HOURS = 24;
const EMAIL_VERIFICATION_TOKEN_RETENTION_HOURS = 24;
const USER_SESSION_RETENTION_DAYS = 90;

export async function GET(req: NextRequest) {
  try {
    await requireCronSecret(req);
  } catch (err) {
    return withRequestId(req, errorResponse(err));
  }

  const now = new Date();
  const results = { passwordResetTokensDeleted: 0, emailVerificationTokensDeleted: 0, sessionsDeleted: 0, subscriptionsExpired: 0, staleWebhookEvents: 0, errors: [] as string[] };

  try {
    const oldResetCutoff = new Date(now.getTime() - PASSWORD_RESET_TOKEN_RETENTION_HOURS * 60 * 60 * 1000);
    const deleteResetResult = await prisma.passwordResetToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: now } },
          { usedAt: { not: null, lt: oldResetCutoff } },
        ],
      },
    });
    results.passwordResetTokensDeleted = deleteResetResult.count;
  } catch (err) {
    results.errors.push(`password reset token cleanup failed: ${(err as Error).message}`);
  }

  try {
    const oldVerificationCutoff = new Date(now.getTime() - EMAIL_VERIFICATION_TOKEN_RETENTION_HOURS * 60 * 60 * 1000);
    const deleteVerificationResult = await prisma.emailVerificationToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: now } },
          { usedAt: { not: null, lt: oldVerificationCutoff } },
        ],
      },
    });
    results.emailVerificationTokensDeleted = deleteVerificationResult.count;
  } catch (err) {
    results.errors.push(`email verification token cleanup failed: ${(err as Error).message}`);
  }

  try {
    // Subscriptions past endAt without auto-renewal (or already cancelled)
    // transition to expired so admin/reporting state is truthful.
    const expired = await prisma.subscription.updateMany({
      where: { status: 'active', autoRenew: false, endAt: { lt: now } },
      data: { status: 'expired', renewalAuthCode: null },
    });
    results.subscriptionsExpired = expired.count;
  } catch (err) {
    results.errors.push(`subscription expiry failed: ${(err as Error).message}`);
  }

  try {
    const db: any = prisma as any;
    if (db.webhookEvent?.count) {
      const stale = await db.webhookEvent.count({
        where: { processedAt: null, receivedAt: { lt: new Date(now.getTime() - 60 * 60 * 1000) } },
      });
      results.staleWebhookEvents = stale;
      if (stale > 0) {
        console.error(`[webhook-inbox] ${stale} unprocessed webhook event(s) older than 1h — check /api/admin/payments/reconciliation`);
      }
    }
  } catch (err) {
    results.errors.push(`webhook inbox sweep failed: ${(err as Error).message}`);
  }

  try {
    const oldSessionCutoff = new Date(now.getTime() - USER_SESSION_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const deleteSessionResult = await prisma.userSession.deleteMany({
      where: { lastSeenAt: { lt: oldSessionCutoff } },
    });
    results.sessionsDeleted = deleteSessionResult.count;
  } catch (err) {
    results.errors.push(`user session cleanup failed: ${(err as Error).message}`);
  }

  return withRequestId(req, NextResponse.json(results));
}

function withRequestId(req: NextRequest, res: NextResponse): NextResponse {
  const requestId = getRequestId(req);
  res.headers.set('x-request-id', requestId);
  return res;
}
