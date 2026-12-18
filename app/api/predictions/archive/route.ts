import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { canView, toTeaser } from '@/lib/entitlement';
import { requireUser, errorResponse } from '@/lib/rbac';
import { checkRateLimit, defaultLimiter } from '@/lib/ratelimit';
import { parsePagination, withPaginationHeaders } from '@/lib/pagination';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req);
    if (!(await checkRateLimit(defaultLimiter, user.sub))) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }

    const { page, pageSize, offset } = parsePagination(req);
    const [posts, total] = await Promise.all([
      prisma.predictionPost.findMany({
      where: { status: 'archived', outcome: { in: ['won', 'lost', 'void'] } },
      orderBy: { updatedAt: 'desc' },
      include: { items: true },
      skip: offset,
      take: pageSize,
      }),
      prisma.predictionPost.count({ where:  { status: 'archived', outcome: { in: ['won', 'lost', 'void'] } } }),
    ]);

    const result = await Promise.all(
      posts.map(async (post) => {
        const allowed = await canView(user.sub, post);
        if (!allowed) return toTeaser(post, (post.items ?? []).length);
        const { createdById: _c, planIds: _p, ...safePost } = post as any;
        return { ...safePost, locked: false };
      }),
    );

    return withPaginationHeaders(NextResponse.json(result), page, pageSize, total);
  } catch (err) {
    return errorResponse(err);
  }
}
