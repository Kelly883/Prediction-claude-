import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { errorResponse } from '@/lib/rbac';
import { checkRateLimit, defaultLimiter, getClientIp } from '@/lib/ratelimit';

export const runtime = 'nodejs';

// Public — visible to logged-out users per PRD Section 6 (Paywall behavior).
// Rate limited even though it's unauthenticated: no auth wall + a DB read
// per request is exactly the shape of endpoint that gets scraped/hammered.
export async function GET(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    if (!(await checkRateLimit(defaultLimiter, ip))) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }
    // Public endpoint: return only the documented, customer-facing plan
    // fields. Internal pricing metadata (e.g. fxMarkupPercent) and audit
    // columns must never be exposed just because they exist on the row.
    // `isActive` is part of the allowlist (P1-02): the query already
    // restricts to active plans, and frontend consumers (SubscriptionCTA,
    // dashboard plan chooser) filter on `p.isActive` — omitting it made
    // them discard every plan and left no purchase options.
    const plans = await prisma.plan.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        durationDays: true,
        priceNGN: true,
        priceUSDOverride: true,
        currency: true,
        accessScope: true,
        categoryIds: true,
        isActive: true,
      },
    });
    return NextResponse.json(plans);
  } catch (err) {
    return errorResponse(err);
  }
}
