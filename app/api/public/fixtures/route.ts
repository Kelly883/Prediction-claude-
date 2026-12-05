import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { checkRateLimit, getClientIp, publicLimiter } from '@/lib/ratelimit';
import { errorResponse } from '@/lib/rbac';
import { utcDayBounds } from '@/lib/predictions/daily';

export const runtime = 'nodejs';

interface PublicFixtureItemResponse {
  id: string;
  match: string | null;
  homeTeam: string | null;
  awayTeam: string | null;
  league: string | null;
  kickoffTime: Date | null;
  matchDateTime: Date | null;
}

interface PublicFixtureResponse {
  id: string;
  scheduledAt: Date;
  status: string;
  matchCount: number;
  league: string | null;
  homeTeam: string | null;
  awayTeam: string | null;
  items: PublicFixtureItemResponse[];
}

export async function GET(req: NextRequest) {
  try {
    const allowed = await checkRateLimit(publicLimiter, `public:fixtures:${getClientIp(req)}`);
    if (!allowed) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }

    const now = new Date();
    const today = utcDayBounds(now);

    const posts = await prisma.predictionPost.findMany({
      where: {
        status: { in: ['published', 'scheduled'] },
        scheduledAt: { gte: today.start, lt: today.end },
      },
      orderBy: { scheduledAt: 'asc' },
      take: 12,
      select: {
        id: true,
        scheduledAt: true,
        status: true,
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

    // Explicit allowlist mapping: never spread DB records, never expose raw
    // admin-authored post titles (which may contain picks, odds, or codes),
    // and never expose prediction picks, booking codes, odds, analysis,
    // confidence, or internal notes.
    const fixtures: PublicFixtureResponse[] = posts.map((post: any) => ({
      id: post.id,
      scheduledAt: post.scheduledAt,
      status: post.status,
      matchCount: Array.isArray(post.items) ? post.items.length : 0,
      league: post.analysisResult?.league ?? null,
      homeTeam: post.analysisResult?.homeTeam ?? null,
      awayTeam: post.analysisResult?.awayTeam ?? null,
      items: (post.items ?? []).map((item: any): PublicFixtureItemResponse => ({
        id: item.id,
        match: item.match ?? null,
        homeTeam: item.homeTeam ?? null,
        awayTeam: item.awayTeam ?? null,
        league: item.league ?? null,
        kickoffTime: item.kickoffTime ?? null,
        matchDateTime: item.matchDateTime ?? null,
      })),
    }));

    const res = NextResponse.json({ fixtures });
    res.headers.set('Cache-Control', 'public, max-age=120, s-maxage=300');
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
