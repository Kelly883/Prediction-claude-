import { NextRequest, NextResponse } from 'next/server';
import { requireUser, errorResponse } from '@/lib/rbac';
import { cancelAutoRenew } from '@/lib/payments';
import { checkRateLimit, paymentLimiter, getClientIp } from '@/lib/ratelimit';
import { requireCsrf, requireSameOrigin } from '@/lib/csrf';
import { serializeSubscription } from '@/lib/serializers';
import { writeAudit } from '@/lib/audit';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    requireSameOrigin(req);
    requireCsrf(req);
    const user = await requireUser(req);
    const ip = getClientIp(req);
    const allowed = await checkRateLimit(paymentLimiter, [ip, `user:${user.sub}`]);
    if (!allowed) {
      return NextResponse.json({ error: 'Too many payment requests, try again shortly' }, { status: 429 });
    }

    const sub = await cancelAutoRenew(user.sub);
    await writeAudit({ actorId: user.sub, action: 'payment.auto_renew_cancelled', targetId: sub.id, metadata: {} });
    return NextResponse.json(serializeSubscription(sub as any));
  } catch (err) {
    return errorResponse(err);
  }
}
