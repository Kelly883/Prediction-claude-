import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { checkRateLimit, publicLimiter } from '@/lib/ratelimit';
import { errorResponse } from '@/lib/rbac';
import { utcDayBounds } from '@/lib/predictions/daily';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  try {
    await checkRateLimit(publicLimiter, 'public:fixtures');

    const now = new Date();
    const today = utcDayBounds(now);

    const posts = await prisma.predictionPost.findMany({
      where: {
        status: { in: ['published', 'scheduled'] },
        scheduledAt: { gte: today.start, lt: today.end },
      },
      orderBy: { scheduledAt: 'asc' },
      take: 12,
      include: {
        items: {
          select: {
            id: true,
            match: true,
            homeTeam: true,
            awayTeam: true,
            league: true,
            kickoffTime: true,
            matchDateTime: true,
          },
          orderBy: { matchDateTime: 'asc' },
          take: 6,
        },
        analysisResult: {
          select: {
            league: true,
            homeTeam: true,
            awayTeam: true,
          },
        },
      },
    });

    const fixtures = posts.map((post) => ({
      id: post.id,
      title: post.title,
      scheduledAt: post.scheduledAt,
      status: post.status,
      matchCount: post.items.length,
      league: post.analysisResult?.league ?? null,
      homeTeam: post.analysisResult?.homeTeam ?? null,
      awayTeam: post.analysisResult?.awayTeam ?? null,
      items: post.items.map((item) => ({
        id: item.id,
        match: item.match,
        homeTeam: item.homeTeam,
        awayTeam: item.awayTeam,
        league: item.league,
        kickoffTime: item.kickoffTime,
        matchDateTime: item.matchDateTime,
      })),
    }));

    const res = NextResponse.json({ fixtures });
    res.headers.set('Cache-Control', 'public, max-age=120, s-maxage=300');
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
