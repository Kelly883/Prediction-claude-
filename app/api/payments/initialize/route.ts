import { NextRequest, NextResponse } from 'next/server';
import { requireUser, errorResponse } from '@/lib/rbac';
import { requireSameOrigin, requireCsrf } from '@/lib/csrf';
import { initializePayment } from '@/lib/payments';
import { writeAudit } from '@/lib/audit';
import { checkRateLimit, paymentLimiter, getClientIp, normalizeIdentifier } from '@/lib/ratelimit';
import { InitializePaymentSchema } from '@/lib/schemas';
import { getRequestId } from '@/lib/request-id';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    requireSameOrigin(req);
    requireCsrf(req);
    const user = await requireUser(req);
    const ip = getClientIp(req);
    const userId = normalizeIdentifier('user', user.sub);

    // Fail-closed payment rate limiting by IP and User ID
    const allowed = await checkRateLimit(paymentLimiter, [ip, userId]);
    if (!allowed) {
      const res = NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
      res.headers.set('x-request-id', requestId);
      return res;
    }

    const { planId, provider, idempotencyKey, autoRenewConsent } = InitializePaymentSchema.parse(await req.json());
    const result = await initializePayment(user.sub, planId, provider ?? 'paystack', { idempotencyKey, autoRenewConsent });
    await writeAudit({ actorId: user.sub, action: 'payment.initialize', metadata: { planId, provider: provider ?? 'paystack' } });
    const res = NextResponse.json(result);
    res.headers.set('x-request-id', requestId);
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
