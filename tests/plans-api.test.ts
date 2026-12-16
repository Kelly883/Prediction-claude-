import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const findMany = vi.hoisted(() => vi.fn());
vi.mock('@/lib/prisma', () => ({
  prisma: { plan: { findMany } },
}));
vi.mock('@/lib/ratelimit', () => ({
  checkRateLimit: vi.fn(async () => true),
  csvUploadLimiter: {},
  bootstrapVerifyLimiter: {},
  bootstrapLimiter: {},
  publicLimiter: {},
  adminLimiter: {},
  paymentLimiter: {},
  authLimiter: {},
  defaultLimiter: {},
  getClientIp: () => '203.0.113.10',
}));

// P1-02 regression: /api/plans omitted `isActive` from its allowlist while
// SubscriptionCTA and the dashboard plan chooser filter on `p.isActive`,
// discarding every plan. The endpoint must stay active-only AND include
// isActive, without leaking internal pricing/audit fields.
describe('P1-02: public plans API', () => {
  beforeEach(() => findMany.mockReset());

  it('returns active plans including isActive, with an explicit allowlist', async () => {
    findMany.mockResolvedValue([
      {
        id: 'plan-1',
        name: 'Monthly',
        durationDays: 30,
        priceNGN: '5000',
        priceUSDOverride: null,
        currency: 'NGN',
        accessScope: 'all',
        categoryIds: [],
        isActive: true,
      },
    ]);
    const { GET } = await import('@/app/api/plans/route');
    const res = await GET(new NextRequest('http://localhost:3000/api/plans'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0].isActive).toBe(true);
    // Consumers filter exactly like this; it must keep the plan.
    expect(body.filter((p: any) => p.isActive)).toHaveLength(1);

    const args = findMany.mock.calls[0][0];
    expect(args.where).toEqual({ isActive: true });
    expect(args.select.isActive).toBe(true);
    // Internal pricing/audit metadata must never be selected.
    for (const field of ['fxMarkupPercent', 'createdAt', 'updatedAt', 'createdById']) {
      expect(args.select[field]).toBeUndefined();
      expect(body[0][field]).toBeUndefined();
    }
  });

  it('returns an empty array when no active plans exist', async () => {
    findMany.mockResolvedValue([]);
    const { GET } = await import('@/app/api/plans/route');
    const res = await GET(new NextRequest('http://localhost:3000/api/plans'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });
});
