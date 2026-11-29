import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/public/fixtures/route';

// Pin "now" so the UTC day the route filters against is deterministic.
const NOW = new Date('2026-11-28T12:00:00.000Z');

const posts = vi.hoisted(() => [] as Array<{
  id: string;
  title: string;
  status: string;
  scheduledAt: Date;
  items: Array<{ id: string; match: string; matchDateTime: Date; prediction: string }>;
}>);

vi.mock('@/lib/prisma', () => ({
  prisma: {
    predictionPost: {
      findMany: vi.fn(async (args: any = {}) => {
        const where = args.where || {};
        let results = posts.value.filter((post) => {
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
          results = [...results].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (dir === 'desc' ? -1 : 1));
        }
        if (args.take) results = results.slice(0, args.take);
        if (args.include?.items) {
          const itemWhere = args.include.items.where || {};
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
      }),
    },
  },
}));

function iso(hoursOffset: number): Date {
  return new Date(NOW.getTime() + hoursOffset * 60 * 60 * 1000);
}

async function seed(post: { id: string; title: string; status: string; scheduledAt: Date; items: Array<{ id: string; match: string; matchDateTime: Date }> }) {
  posts.value.push({ ...post, items: post.items.map((i) => ({ ...i, prediction: 'Home' })) });
}

describe('GET /api/public/fixtures (UTC day filtering)', () => {
  beforeEach(() => {
    posts.value = [];
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns only fixtures whose scheduledAt falls within today\'s UTC day', async () => {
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
    // Non-published statuses are excluded even within the day.
    await seed({
      id: 'post-draft', title: 'Draft vs Match', status: 'draft',
      scheduledAt: iso(2), items: [{ id: 'i6', match: 'Draft vs Match', matchDateTime: iso(2) }],
    });

    const res = await GET(new NextRequest('http://localhost:3000/api/public/fixtures'));
    expect(res.ok).toBe(true);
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
});
