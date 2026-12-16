import { NextRequest, NextResponse } from 'next/server';
import { requireUser, errorResponse } from '@/lib/rbac';
import { getViewerMediaBuffer } from '@/lib/media';
import { checkRateLimit, defaultLimiter } from '@/lib/ratelimit';

export const runtime = 'nodejs';

// Authenticated media proxy. getViewerMediaBuffer re-checks entitlement
// server-side and serves ordinary viewers only their own watermarked copy;
// the clean original is never exposed here.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser(req);
    if (!(await checkRateLimit(defaultLimiter, user.sub))) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }
    const { id } = await params;
    const { buffer, mimeType } = await getViewerMediaBuffer(user.sub, id);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Length': buffer.length.toString(),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
