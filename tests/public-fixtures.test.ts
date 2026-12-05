import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/public/fixtures/route';

// Pin "now" so the UTC day the route filters against is deterministic.
const NOW = new Date('2026-11-28T12:00:00.000Z');

interface SeedItem {
  id: string;
  match: string;
  homeTeam?: string | null;
  awayTeam?: string | null;
  league?: string | null;
  kickoffTime?: Date | null;
  matchDateTime: Date;
  prediction?: string;
  odds?: number | null;
  analysis?: string | null;
}

interface SeedPost {
  id: string;
  title: string;
  status: string;
  visibility?: string;
  freeUntil?: Date | null;
  planIds?: string[];
  bookingCode?: string;
  bodyNotes?: string | null;
  outcome?: string;
  createdById?: string;
  scheduledAt: Date;
  analysisResult?: {
    league?: string | null;
    homeTeam?: string | null;
    awayTeam?: string | null;
    confidence?: number;
    recommendedPick?: string;
  } | null;
  items: SeedItem[];
}

let posts: SeedPost[] = [];
const findManyMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/prisma', () => ({
  prisma: {
    predictionPost: {
      findMany: findManyMock,
    },
  },
}));

function iso(hoursOffset: number): Date {
  return new Date(NOW.getTime() + hoursOffset * 60 * 60 * 1000);
}

async function seed(post: SeedPost) {
  posts.push({
    visibility: 'subscribers',
    freeUntil: null,
    planIds: ['plan-vip'],
    bookingCode: 'SECRET-CODE-999',
    bodyNotes: 'Internal high-confidence VIP slip notes',
    outcome: 'pending',
    createdById: 'admin-1',
    ...post,
    items: post.items.map((i) => ({
      homeTeam: i.match.split(' vs ')[0] ?? null,
      awayTeam: i.match.split(' vs ')[1] ?? null,
      league: 'Premier League',
      kickoffTime: i.matchDateTime,
      prediction: 'Home Win & Over 2.5',
      odds: 2.45,
      analysis: 'Detailed proprietary match analysis',
      ...i,
    })),
  });
}

describe('GET /api/public/fixtures (UTC day filtering & public metadata allowlist)', () => {
  beforeEach(() => {
    posts = [];
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    findManyMock.mockImplementation(async (args: any = {}) => {
      const where = args.where || {};
      let results = posts.filter((post) => {
        if (where.status?.in && !where.status.in.includes(post.status)) return false;
        if (where.scheduledAt) {
          const t = post.scheduledAt.getTime();
          if (where.scheduledAt.gte && t < new Date(where.scheduledAt.gte).getTime()) return false;
          if (where.scheduledAt.lt && t >= new Date(where.scheduledAt.lt).getTime()) return false;
        }
        return true;
      });
      if (args.orderBy) {
        const [[key, dir]] = Object.entries(args.orderBy);
        results = [...results].sort((a: any, b: any) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (dir === 'desc' ? -1 : 1));
      }
      if (args.take) results = results.slice(0, args.take);
      const itemConfig = args.include?.items ?? args.select?.items;
      if (itemConfig) {
        const itemWhere = itemConfig.where || {};
        results = results.map((post) => ({
          ...post,
          items: post.items.filter((item) => {
            if (itemWhere.matchDateTime) {
              const t = item.matchDateTime.getTime();
              if (itemWhere.matchDateTime.gte && t < new Date(itemWhere.matchDateTime.gte).getTime()) return false;
              if (itemWhere.matchDateTime.lt && t >= new Date(itemWhere.matchDateTime.lt).getTime()) return false;
            }
            return true;
          }),
        }));
      }
      return results;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('remains accessible without authentication and returns only fixtures scheduled within today\'s UTC day', async () => {
    await seed({
      id: 'post-1', title: 'Arsenal vs Chelsea', status: 'published',
      scheduledAt: iso(0), items: [{ id: 'i1', match: 'Arsenal vs Chelsea', matchDateTime: iso(0) }],
    });
    await seed({
      id: 'post-2', title: 'Millwall vs Burnley', status: 'scheduled',
      scheduledAt: iso(11), items: [{ id: 'i2', match: 'Millwall vs Burnley', matchDateTime: iso(11) }],
    });
    await seed({
      id: 'post-yesterday', title: 'Old vs Stale', status: 'published',
      scheduledAt: iso(-24), items: [{ id: 'i3', match: 'Old vs Stale', matchDateTime: iso(-24) }],
    });
    await seed({
      id: 'post-tomorrow', title: 'Next vs Upcoming', status: 'published',
      scheduledAt: iso(24), items: [{ id: 'i4', match: 'Next vs Upcoming', matchDateTime: iso(24) }],
    });
    // Exactly at the exclusive end boundary (next UTC midnight): excluded.
    await seed({
      id: 'post-boundary', title: 'Edge vs Case', status: 'published',
      scheduledAt: new Date('2026-11-29T00:00:00.000Z'),
      items: [{ id: 'i5', match: 'Edge vs Case', matchDateTime: new Date('2026-11-29T00:00:00.000Z') }],
    });
    // Non-published/draft/archived statuses are excluded even within the day.
    await seed({
      id: 'post-draft', title: 'Draft vs Match', status: 'draft',
      scheduledAt: iso(2), items: [{ id: 'i6', match: 'Draft vs Match', matchDateTime: iso(2) }],
    });

    const res = await GET(new NextRequest('http://localhost:3000/api/public/fixtures'));
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.fixtures.map((f: { id: string }) => f.id);
    expect(ids).toEqual(['post-1', 'post-2']);
    expect(body.fixtures.length).toBe(2);
  });

  it('orders fixtures by scheduledAt ascending', async () => {
    await seed({ id: 'post-late', title: 'Late vs Match', status: 'published', scheduledAt: iso(6), items: [{ id: 'i1', match: 'Late vs Match', matchDateTime: iso(6) }] });
    await seed({ id: 'post-early', title: 'Early vs Match', status: 'published', scheduledAt: iso(1), items: [{ id: 'i2', match: 'Early vs Match', matchDateTime: iso(1) }] });

    const res = await GET(new NextRequest('http://localhost:3000/api/public/fixtures'));
    const body = await res.json();
    const ids = body.fixtures.map((f: { id: string }) => f.id);
    expect(ids).toEqual(['post-early', 'post-late']);
  });

  it('returns public fixture metadata (teams, league, kickoff) needed by MatchdayPreview', async () => {
    await seed({
      id: 'post-meta',
      title: 'Real Madrid vs Barcelona',
      status: 'published',
      scheduledAt: iso(3),
      analysisResult: {
        league: 'La Liga',
        homeTeam: 'Real Madrid',
        awayTeam: 'Barcelona',
        confidence: 0.87,
        recommendedPick: 'Over 2.5',
      },
      items: [
        {
          id: 'item-meta',
          match: 'Real Madrid vs Barcelona',
          homeTeam: 'Real Madrid',
          awayTeam: 'Barcelona',
          league: 'La Liga',
          kickoffTime: iso(3),
          matchDateTime: iso(3),
        },
      ],
    });

    const res = await GET(new NextRequest('http://localhost:3000/api/public/fixtures'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.fixtures).toHaveLength(1);

    const fixture = body.fixtures[0];
    expect(fixture).toMatchObject({
      id: 'post-meta',
      status: 'published',
      matchCount: 1,
      league: 'La Liga',
      homeTeam: 'Real Madrid',
      awayTeam: 'Barcelona',
    });
    expect(fixture).not.toHaveProperty('title');
    expect(fixture.scheduledAt).toBe(iso(3).toISOString());
    expect(fixture.items[0]).toEqual({
      id: 'item-meta',
      match: 'Real Madrid vs Barcelona',
      homeTeam: 'Real Madrid',
      awayTeam: 'Barcelona',
      league: 'La Liga',
      kickoffTime: iso(3).toISOString(),
      matchDateTime: iso(3).toISOString(),
    });
  });

  it('never exposes restricted prediction picks, booking codes, odds, analysis, confidence, internal fields, or raw admin titles for subscriber, plan-specific, or scheduled posts', async () => {
    await seed({
      id: 'post-sub',
      title: 'VIP HIGH-ODDS COMBO: Arsenal Win @ 1.95 - 91% Confidence - CODE: BOOK-SUB-123',
      status: 'published',
      visibility: 'subscribers',
      planIds: ['plan-vip'],
      bookingCode: 'BOOK-SUB-123',
      bodyNotes: 'VIP staking plan 5 units',
      scheduledAt: iso(1),
      analysisResult: {
        league: 'Premier League',
        homeTeam: 'Arsenal',
        awayTeam: 'Chelsea',
        confidence: 0.91,
        recommendedPick: 'Arsenal Win',
      },
      items: [
        {
          id: 'item-sub',
          match: 'Arsenal vs Chelsea',
          matchDateTime: iso(1),
          prediction: 'Home Win',
          odds: 1.95,
          analysis: 'Arsenal xG edge at Emirates',
        },
      ],
    });

    await seed({
      id: 'post-sched',
      title: 'PRO SCHEDULED SLIP: BTTS Yes @ 1.80 - CODE: BOOK-SCHED-456',
      status: 'scheduled',
      visibility: 'plan_specific',
      planIds: ['plan-pro'],
      bookingCode: 'BOOK-SCHED-456',
      bodyNotes: 'Unpublished scheduled VIP pick',
      scheduledAt: iso(4),
      items: [
        {
          id: 'item-sched',
          match: 'Inter vs Milan',
          league: 'Serie A',
          matchDateTime: iso(4),
          prediction: 'BTTS Yes',
          odds: 1.80,
          analysis: 'Derby attacking trend',
        },
      ],
    });

    const res = await GET(new NextRequest('http://localhost:3000/api/public/fixtures'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.fixtures).toHaveLength(2);

    for (const fixture of body.fixtures) {
      expect(fixture).not.toHaveProperty('title');
      expect(fixture).not.toHaveProperty('bookingCode');
      expect(fixture).not.toHaveProperty('bodyNotes');
      expect(fixture).not.toHaveProperty('visibility');
      expect(fixture).not.toHaveProperty('freeUntil');
      expect(fixture).not.toHaveProperty('planIds');
      expect(fixture).not.toHaveProperty('outcome');
      expect(fixture).not.toHaveProperty('createdById');
      expect(fixture).not.toHaveProperty('analysisResult');
      expect(fixture).not.toHaveProperty('confidence');
      expect(fixture).not.toHaveProperty('prediction');
      expect(fixture).not.toHaveProperty('odds');
      expect(fixture).not.toHaveProperty('analysis');

      for (const item of fixture.items) {
        expect(item).not.toHaveProperty('prediction');
        expect(item).not.toHaveProperty('odds');
        expect(item).not.toHaveProperty('analysis');
        expect(item).not.toHaveProperty('confidence');
        expect(item).not.toHaveProperty('bookingCode');
        expect(Object.keys(item).sort()).toEqual([
          'awayTeam',
          'homeTeam',
          'id',
          'kickoffTime',
          'league',
          'match',
          'matchDateTime',
        ]);
      }
    }

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('VIP HIGH-ODDS COMBO');
    expect(serialized).not.toContain('PRO SCHEDULED SLIP');
    expect(serialized).not.toContain('Home Win');
    expect(serialized).not.toContain('BTTS Yes');
    expect(serialized).not.toContain('BOOK-SUB-123');
    expect(serialized).not.toContain('BOOK-SCHED-456');
    expect(serialized).not.toContain('VIP staking plan');
    expect(serialized).not.toContain('Arsenal xG edge');
    expect(serialized).not.toContain('Derby attacking trend');
    expect(serialized).not.toContain('1.95');
    expect(serialized).not.toContain('1.80');
    expect(serialized).not.toContain('0.91');
  });

  it('uses an explicit Prisma select without querying title or restricted columns', async () => {
    await GET(new NextRequest('http://localhost:3000/api/public/fixtures'));
    const callArg = findManyMock.mock.calls[0]?.[0];
    expect(callArg?.select).toBeDefined();
    expect(callArg?.include).toBeUndefined();
    expect(callArg.select.title).toBeUndefined();
    expect(callArg.select.bookingCode).toBeUndefined();
    expect(callArg.select.bodyNotes).toBeUndefined();
    expect(callArg.select.items.select).toEqual({
      id: true,
      match: true,
      homeTeam: true,
      awayTeam: true,
      league: true,
      kickoffTime: true,
      matchDateTime: true,
    });
    expect(callArg.select.items.select.prediction).toBeUndefined();
    expect(callArg.select.items.select.odds).toBeUndefined();
    expect(callArg.select.items.select.analysis).toBeUndefined();
  });

  it('ensures malicious or sensitive administrator-authored titles cannot leak via published or scheduled posts', async () => {
    await seed({
      id: 'post-leak-attempt',
      title: 'CONFIRMED VIP PICK: Over 2.5 Goals @ 2.10 Odds - 95% Confidence - CODE: BOOK-LEAK-999',
      status: 'published',
      scheduledAt: iso(2),
      items: [{ id: 'i-leak', match: 'Arsenal vs Chelsea', matchDateTime: iso(2) }],
    });
    await seed({
      id: 'post-sched-leak',
      title: 'UNPUBLISHED PRO PICK: Draw @ 3.40 Odds - CODE: BOOK-SCHED-888 - Internal analysis notes',
      status: 'scheduled',
      scheduledAt: iso(5),
      items: [{ id: 'i-sched-leak', match: 'Inter vs Milan', matchDateTime: iso(5) }],
    });

    const res = await GET(new NextRequest('http://localhost:3000/api/public/fixtures'));
    expect(res.status).toBe(200);
    const body = await res.json();
    const rawJson = JSON.stringify(body);

    expect(rawJson).not.toContain('CONFIRMED VIP PICK');
    expect(rawJson).not.toContain('Over 2.5 Goals');
    expect(rawJson).not.toContain('2.10');
    expect(rawJson).not.toContain('95%');
    expect(rawJson).not.toContain('BOOK-LEAK-999');
    expect(rawJson).not.toContain('UNPUBLISHED PRO PICK');
    expect(rawJson).not.toContain('3.40');
    expect(rawJson).not.toContain('BOOK-SCHED-888');
    expect(rawJson).not.toContain('Internal analysis notes');

    for (const f of body.fixtures) {
      expect(f).not.toHaveProperty('title');
    }
  });
});
