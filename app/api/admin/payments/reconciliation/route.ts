import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requirePermission, requirePermissionWith2FA, errorResponse, ApiError } from '@/lib/rbac';
import { PERMISSIONS } from '@/lib/permissions';
import { requireSameOrigin, requireCsrf } from '@/lib/csrf';
import { writeAuditStrict } from '@/lib/audit';
import { checkRateLimit, adminLimiter, getClientIp } from '@/lib/ratelimit';

export const runtime = 'nodejs';

/** Admin reconciliation queue: stuck renewals + unprocessed webhook events. */
export async function GET(req: NextRequest) {
  try {
    await requirePermission(req, PERMISSIONS.pages.transactions);
    const [subscriptions, webhookEvents] = await Promise.all([
      prisma.subscription.findMany({
        where: { renewalStatus: 'reconciliation_required' },
        select: {
          id: true, userId: true, planId: true, status: true, endAt: true,
          renewalProvider: true, renewalReference: true, renewalAttempts: true,
          lastRenewalError: true, renewalLockedAt: true,
          user: { select: { email: true } },
        },
        orderBy: { renewalLockedAt: 'asc' },
        take: 100,
      }),
      (prisma as any).webhookEvent?.findMany({
        where: { processedAt: null },
        orderBy: { receivedAt: 'asc' },
        take: 100,
      }).catch(() => []) ?? [],
    ]);
    return NextResponse.json({ subscriptions, webhookEvents });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Controlled admin actions on a stuck renewal. `retry` re-arms the cron
 * (which verifies by the original reference before any charge — it never
 * blindly re-charges). `expire` ends the subscription without charging.
 * Both require 2FA and are strictly audited.
 */
export async function POST(req: NextRequest) {
  try {
    requireSameOrigin(req);
    requireCsrf(req);
    const admin = await requirePermissionWith2FA(req, PERMISSIONS.pages.transactions);
    if (!(await checkRateLimit(adminLimiter, [getClientIp(req), `admin:${admin.sub}`]))) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }
    const body = await req.json().catch(() => ({}));
    const { subscriptionId, action } = body ?? {};
    if (typeof subscriptionId !== 'string' || !['retry', 'expire'].includes(action)) {
      throw new ApiError(400, 'subscriptionId and action (retry|expire) are required');
    }
    const sub = await prisma.subscription.findUnique({ where: { id: subscriptionId } });
    if (!sub) throw new ApiError(404, 'Subscription not found');
    if (sub.renewalStatus !== 'reconciliation_required') {
      throw new ApiError(409, 'Subscription is not in reconciliation');
    }
    await writeAuditStrict({
      actorId: admin.sub,
      action: `payment.reconciliation_${action}`,
      targetId: subscriptionId,
      metadata: { reference: sub.renewalReference, lastError: sub.lastRenewalError },
    });
    const updated = await prisma.subscription.update({
      where: { id: subscriptionId },
      data:
        action === 'retry'
          ? { renewalStatus: 'failed', renewalLockedAt: null }
          : { status: 'expired', autoRenew: false, renewalAuthCode: null, renewalStatus: 'failed', renewalLockedAt: null, renewalReference: null },
    });
    return NextResponse.json({ id: updated.id, renewalStatus: updated.renewalStatus, status: updated.status });
  } catch (err) {
    return errorResponse(err);
  }
}
