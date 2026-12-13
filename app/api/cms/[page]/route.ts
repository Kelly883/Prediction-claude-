import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { errorResponse } from '@/lib/rbac';
import { checkRateLimit, defaultLimiter, getClientIp } from '@/lib/ratelimit';

export const runtime = 'nodejs';

export async function GET(req: NextRequest, { params }: { params: Promise<{ page: string }> }) {
  try {
    const ip = getClientIp(req);
    if (!(await checkRateLimit(defaultLimiter, ip))) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }
    const { page } = await params;
    // Restrict the path segment to a safe slug shape before it reaches the DB.
    if (!/^[A-Za-z0-9/_-]{1,64}$/.test(page)) {
      return NextResponse.json({ error: 'Invalid page.' }, { status: 400 });
    }

    // CmsSection has no draft/published flag: the admin upsert IS the
    // publish action, so every stored row is public content by design.
    // Return only the fields the renderer needs. `updatedById` is internal
    // authorization/audit metadata and must never be in a public response.
    const sections = await prisma.cmsSection.findMany({
      where: { page },
      orderBy: { updatedAt: 'asc' },
      select: { id: true, page: true, key: true, content: true, updatedAt: true },
    });
    return NextResponse.json(sections);
  } catch (err) {
    return errorResponse(err);
  }
}
