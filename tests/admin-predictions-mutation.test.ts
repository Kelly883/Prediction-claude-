import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const ADMIN_ID = 'bb90f931-813e-40ba-ae54-4ae909946224';

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  plan: { findMany: vi.fn() },
  predictionPost: {
    create: vi.fn(),
    update: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    delete: vi.fn(),
  },
  auditLog: { create: vi.fn() },
  mediaAsset: { findMany: vi.fn() },
}));

vi.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));

vi.mock('@/lib/rbac', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    requirePermission: vi.fn().mockResolvedValue({
      sub: 'bb90f931-813e-40ba-ae54-4ae909946224',
      role: 'admin',
      permissions: ['predictions:create', 'predictions:update'],
    }),
    requireUser: vi.fn().mockResolvedValue({ sub: 'bb90f931-813e-40ba-ae54-4ae909946224', role: 'admin' }),
    hasPermission: vi.fn().mockReturnValue(true),
  };
});

vi.mock('@/lib/audit', () => ({
  writeAudit: vi.fn(), writeAuditStrict: vi.fn(async () => {}).mockResolvedValue({ id: 'audit-1' }),
}));

vi.mock('@/lib/ratelimit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue(true),
  csvUploadLimiter: {},
  bootstrapVerifyLimiter: {},
  bootstrapLimiter: {},
  adminLimiter: {},
  paymentLimiter: {},
  authLimiter: {},
  defaultLimiter: {},
  publicLimiter: {},
}));

import { POST as createPrediction } from '@/app/api/admin/predictions/route';
import { PATCH as updatePrediction } from '@/app/api/admin/predictions/[id]/route';

function makeRequest(body: any, method = 'POST', csrfToken = 'test-csrf-token') {
  return new NextRequest('http://localhost:3000/api/admin/predictions', {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-csrf-token': csrfToken,
      Cookie: `x-csrf-token=${csrfToken}`,
      Origin: 'http://localhost:3000',
    },
    body: JSON.stringify(body),
  });
}

function makePatchRequest(id: string, body: any, csrfToken = 'test-csrf-token') {
  return new NextRequest(`http://localhost:3000/api/admin/predictions/${id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'x-csrf-token': csrfToken,
      Cookie: `x-csrf-token=${csrfToken}`,
      Origin: 'http://localhost:3000',
    },
    body: JSON.stringify(body),
  });
}

describe('Authenticated Prediction API Mutation Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('A. Creates one prediction post containing one match', async () => {
    const createdPost = {
      id: 'post-mutation-1',
      title: 'Single Match Post',
      scheduledAt: new Date('2026-11-29T20:00:00.000Z'),
      bookingCode: 'BK12345',
      status: 'draft',
      createdById: 'bb90f931-813e-40ba-ae54-4ae909946224',
      items: [
        {
          id: 'item-1',
          postId: 'post-mutation-1',
          match: 'Arsenal vs Chelsea',
          homeTeam: 'Arsenal',
          awayTeam: 'Chelsea',
          league: 'Premier League',
          kickoffTime: new Date('2026-11-29T20:00:00.000Z'),
          odds: 1.85,
          analysis: 'Arsenal strong at home',
          prediction: 'Over 2.5 Goals',
          matchDateTime: new Date('2026-11-29T20:00:00.000Z'),
        },
      ],
    };
    mockPrisma.predictionPost.create.mockResolvedValue(createdPost);

    const body = {
      title: 'Single Match Post',
      scheduledAt: '2026-11-29T20:00:00.000Z',
      bookingCode: 'BK12345',
      visibility: 'subscribers',
      items: [{
        homeTeam: 'Arsenal',
        awayTeam: 'Chelsea',
        league: 'Premier League',
        kickoffTime: '2026-11-29T20:00:00.000Z',
        pick: 'Over 2.5 Goals',
        odds: 1.85,
        analysis: 'Arsenal strong at home',
        prediction: 'Over 2.5 Goals',
      }],
    };

    const req = makeRequest(body);
    const res = await createPrediction(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.id).toBe('post-mutation-1');
    expect(json.title).toBe('Single Match Post');
    expect(json.items.length).toBe(1);
    expect(json.items[0].homeTeam).toBe('Arsenal');
    expect(json.items[0].awayTeam).toBe('Chelsea');
    expect(json.items[0].league).toBe('Premier League');
    expect(json.items[0].odds).toBe(1.85);
    expect(json.items[0].analysis).toBe('Arsenal strong at home');

    expect(mockPrisma.predictionPost.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: 'Single Match Post',
        bookingCode: 'BK12345',
        visibility: 'subscribers',
        createdById: 'bb90f931-813e-40ba-ae54-4ae909946224',
        items: expect.objectContaining({
          create: expect.arrayContaining([
            expect.objectContaining({
              homeTeam: 'Arsenal',
              awayTeam: 'Chelsea',
              league: 'Premier League',
              odds: 1.85,
              analysis: 'Arsenal strong at home',
              prediction: 'Over 2.5 Goals',
            }),
          ]),
        }),
      }),
    });
  });

  it('B. Creates another post containing three matches with different leagues/times/picks/odds/analysis', async () => {
    const createdPost = {
      id: 'post-mutation-2',
      title: 'Three Match Accumulator',
      scheduledAt: new Date('2026-11-30T15:00:00.000Z'),
      bookingCode: 'BK67890',
      status: 'draft',
      createdById: 'bb90f931-813e-40ba-ae54-4ae909946224',
      items: [
        { id: 'item-2a', homeTeam: 'Real Madrid', awayTeam: 'Barcelona', league: 'La Liga', kickoffTime: new Date('2026-11-30T16:00:00.000Z'), odds: 2.10, analysis: '', prediction: 'Home Win', match: 'Real Madrid vs Barcelona', matchDateTime: new Date('2026-11-30T16:00:00.000Z') },
        { id: 'item-2b', homeTeam: 'Bayern Munich', awayTeam: 'Borussia Dortmund', league: 'Bundesliga', kickoffTime: new Date('2026-11-30T17:30:00.000Z'), odds: 1.65, analysis: '', prediction: 'Both Teams Score', match: 'Bayern Munich vs Borussia Dortmund', matchDateTime: new Date('2026-11-30T17:30:00.000Z') },
        { id: 'item-2c', homeTeam: 'Juventus', awayTeam: 'AC Milan', league: 'Serie A', kickoffTime: new Date('2026-11-30T19:45:00.000Z'), odds: 1.90, analysis: '', prediction: 'Under 2.5', match: 'Juventus vs AC Milan', matchDateTime: new Date('2026-11-30T19:45:00.000Z') },
      ],
    };
    mockPrisma.predictionPost.create.mockResolvedValue(createdPost);

    const body = {
      title: 'Three Match Accumulator',
      scheduledAt: '2026-11-30T15:00:00.000Z',
      bookingCode: 'BK67890',
      visibility: 'subscribers',
      items: [
        { homeTeam: 'Real Madrid', awayTeam: 'Barcelona', league: 'La Liga', kickoffTime: '2026-11-30T16:00:00.000Z', pick: 'Home Win', odds: 2.10, analysis: '', prediction: 'Home Win' },
        { homeTeam: 'Bayern Munich', awayTeam: 'Borussia Dortmund', league: 'Bundesliga', kickoffTime: '2026-11-30T17:30:00.000Z', pick: 'Both Teams Score', odds: 1.65, analysis: '', prediction: 'Both Teams Score' },
        { homeTeam: 'Juventus', awayTeam: 'AC Milan', league: 'Serie A', kickoffTime: '2026-11-30T19:45:00.000Z', pick: 'Under 2.5', odds: 1.90, analysis: '', prediction: 'Under 2.5' },
      ],
    };

    const req = makeRequest(body);
    const res = await createPrediction(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.items.length).toBe(3);
    expect(json.items[0].homeTeam).toBe('Real Madrid');
    expect(json.items[0].awayTeam).toBe('Barcelona');
    expect(json.items[0].league).toBe('La Liga');
    expect(json.items[0].odds).toBe(2.10);
    expect(json.items[1].homeTeam).toBe('Bayern Munich');
    expect(json.items[1].league).toBe('Bundesliga');
    expect(json.items[1].odds).toBe(1.65);
    expect(json.items[2].homeTeam).toBe('Juventus');
    expect(json.items[2].league).toBe('Serie A');
    expect(json.items[2].odds).toBe(1.90);
  });

  it('C. Creates a post without optional odds and analysis', async () => {
    const createdPost = {
      id: 'post-mutation-3',
      title: 'Quick Pick',
      scheduledAt: new Date('2026-12-01T14:00:00.000Z'),
      bookingCode: '',
      status: 'draft',
      createdById: 'bb90f931-813e-40ba-ae54-4ae909946224',
      items: [
        {
          id: 'item-3',
          homeTeam: 'Liverpool',
          awayTeam: 'Man City',
          league: 'Premier League',
          kickoffTime: new Date('2026-12-01T14:00:00.000Z'),
          odds: null,
          analysis: null,
          prediction: 'Home Win',
          match: 'Liverpool vs Man City',
          matchDateTime: new Date('2026-12-01T14:00:00.000Z'),
        },
      ],
    };
    mockPrisma.predictionPost.create.mockResolvedValue(createdPost);

    const body = {
      title: 'Quick Pick',
      scheduledAt: '2026-12-01T14:00:00.000Z',
      bookingCode: '',
      visibility: 'subscribers',
      items: [{
        homeTeam: 'Liverpool',
        awayTeam: 'Man City',
        league: 'Premier League',
        kickoffTime: '2026-12-01T14:00:00.000Z',
        pick: 'Home Win',
        odds: undefined,
        analysis: undefined,
        prediction: 'Home Win',
      }],
    };

    const req = makeRequest(body);
    const res = await createPrediction(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.items[0].odds).toBeNull();
    expect(json.items[0].analysis).toBeNull();
  });

  it('D. Edits an existing post and verifies all structured fields persist', async () => {
    const existingPost = {
      id: 'post-mutation-1',
      title: 'Original Title',
      visibility: 'subscribers',
      planIds: [],
      items: [
        {
          id: 'item-1',
          match: 'Arsenal vs Chelsea',
          homeTeam: 'Arsenal',
          awayTeam: 'Chelsea',
          league: 'Premier League',
          kickoffTime: new Date('2026-11-29T20:00:00.000Z'),
          odds: 1.85,
          analysis: 'Original analysis',
          prediction: 'Over 2.5 Goals',
          matchDateTime: new Date('2026-11-29T20:00:00.000Z'),
        },
      ],
    };
    const updatedPost = {
      id: 'post-mutation-1',
      title: 'Updated Title',
      visibility: 'subscribers',
      planIds: [],
      items: [
        {
          id: 'item-1',
          match: 'Arsenal vs Chelsea',
          homeTeam: 'Arsenal',
          awayTeam: 'Chelsea',
          league: 'Premier League',
          kickoffTime: new Date('2026-11-29T20:00:00.000Z'),
          odds: 2.00,
          analysis: 'Updated analysis',
          prediction: 'Over 2.5 Goals @ 2.00',
          matchDateTime: new Date('2026-11-29T20:00:00.000Z'),
        },
      ],
    };
    mockPrisma.predictionPost.findUnique.mockResolvedValue(existingPost);
    mockPrisma.predictionPost.update.mockResolvedValue(updatedPost);

    const body = {
      title: 'Updated Title',
      items: [{
        homeTeam: 'Arsenal',
        awayTeam: 'Chelsea',
        league: 'Premier League',
        kickoffTime: '2026-11-29T20:00:00.000Z',
        pick: 'Over 2.5 Goals @ 2.00',
        odds: 2.00,
        analysis: 'Updated analysis',
        prediction: 'Over 2.5 Goals @ 2.00',
      }],
    };

    const req = makePatchRequest('post-mutation-1', body);
    const res = await updatePrediction(req, { params: Promise.resolve({ id: 'post-mutation-1' }) });
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.title).toBe('Updated Title');
    expect(json.items[0].odds).toBe(2.00);
    expect(json.items[0].analysis).toBe('Updated analysis');
    expect(json.items[0].homeTeam).toBe('Arsenal');
    expect(json.items[0].awayTeam).toBe('Chelsea');
    expect(json.items[0].league).toBe('Premier League');

    expect(mockPrisma.predictionPost.update).toHaveBeenCalledWith({
      where: { id: 'post-mutation-1' },
      data: expect.objectContaining({
        title: 'Updated Title',
        items: expect.objectContaining({
          deleteMany: {},
          create: expect.arrayContaining([
            expect.objectContaining({
              homeTeam: 'Arsenal',
              awayTeam: 'Chelsea',
              league: 'Premier League',
              odds: 2.00,
              analysis: 'Updated analysis',
            }),
          ]),
        }),
      }),
    });
  });

  it('E. Removes one match from a post and saves', async () => {
    const existingPost = {
      id: 'post-mutation-2',
      title: 'Three Match Accumulator',
      visibility: 'subscribers',
      planIds: [],
      items: [
        { id: 'item-2a', match: 'Real Madrid vs Barcelona', homeTeam: 'Real Madrid', awayTeam: 'Barcelona', league: 'La Liga', prediction: 'Home Win' },
        { id: 'item-2b', match: 'Bayern Munich vs Borussia Dortmund', homeTeam: 'Bayern Munich', awayTeam: 'Borussia Dortmund', league: 'Bundesliga', prediction: 'Both Teams Score' },
        { id: 'item-2c', match: 'Juventus vs AC Milan', homeTeam: 'Juventus', awayTeam: 'AC Milan', league: 'Serie A', prediction: 'Under 2.5' },
      ],
    };
    const updatedPost = {
      id: 'post-mutation-2',
      title: 'Two Match Accumulator',
      visibility: 'subscribers',
      planIds: [],
      items: [
        { id: 'item-2a', match: 'Real Madrid vs Barcelona', homeTeam: 'Real Madrid', awayTeam: 'Barcelona', league: 'La Liga', prediction: 'Home Win' },
        { id: 'item-2c', match: 'Juventus vs AC Milan', homeTeam: 'Juventus', awayTeam: 'AC Milan', league: 'Serie A', prediction: 'Under 2.5' },
      ],
    };
    mockPrisma.predictionPost.findUnique.mockResolvedValue(existingPost);
    mockPrisma.predictionPost.update.mockResolvedValue(updatedPost);

    const body = {
      title: 'Two Match Accumulator',
      items: [
        { homeTeam: 'Real Madrid', awayTeam: 'Barcelona', league: 'La Liga', kickoffTime: '2026-11-30T16:00:00.000Z', pick: 'Home Win', odds: 2.10, analysis: '', prediction: 'Home Win' },
        { homeTeam: 'Juventus', awayTeam: 'AC Milan', league: 'Serie A', kickoffTime: '2026-11-30T19:45:00.000Z', pick: 'Under 2.5', odds: 1.90, analysis: '', prediction: 'Under 2.5' },
      ],
    };

    const req = makePatchRequest('post-mutation-2', body);
    const res = await updatePrediction(req, { params: Promise.resolve({ id: 'post-mutation-2' }) });
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.items.length).toBe(2);
    expect(json.items.map((i: any) => i.homeTeam)).toContain('Real Madrid');
    expect(json.items.map((i: any) => i.homeTeam)).toContain('Juventus');
    expect(json.items.map((i: any) => i.homeTeam)).not.toContain('Bayern Munich');
  });

  it('F. Rejects invalid submissions with validation errors', async () => {
    // Missing required title
    const req1 = makeRequest({
      scheduledAt: '2026-11-29T20:00:00.000Z',
      items: [{ homeTeam: 'Arsenal', awayTeam: 'Chelsea', league: 'Premier League', kickoffTime: '2026-11-29T20:00:00.000Z', pick: 'Home Win', odds: 1.85, analysis: '', prediction: 'Home Win' }],
    });
    const res1 = await createPrediction(req1);
    expect(res1.status).toBe(400);

    // Missing required homeTeam in item
    const req2 = makeRequest({
      title: 'Test Post',
      scheduledAt: '2026-11-29T20:00:00.000Z',
      items: [{ awayTeam: 'Chelsea', league: 'Premier League', kickoffTime: '2026-11-29T20:00:00.000Z', pick: 'Home Win', odds: 1.85, analysis: '', prediction: 'Home Win' }],
    });
    const res2 = await createPrediction(req2);
    expect(res2.status).toBe(400);

    // Invalid odds (negative)
    const req3 = makeRequest({
      title: 'Test Post',
      scheduledAt: '2026-11-29T20:00:00.000Z',
      items: [{ homeTeam: 'Arsenal', awayTeam: 'Chelsea', league: 'Premier League', kickoffTime: '2026-11-29T20:00:00.000Z', pick: 'Home Win', odds: -1.00, analysis: '', prediction: 'Home Win' }],
    });
    const res3 = await createPrediction(req3);
    expect(res3.status).toBe(400);
  });

  it('G. Rejects unauthorized users from creating prediction posts', async () => {
    const { requirePermission } = await import('@/lib/rbac');
    (requirePermission as any).mockRejectedValueOnce(new Error('Forbidden'));

    const body = {
      title: 'Unauthorized Post',
      scheduledAt: '2026-11-29T20:00:00.000Z',
      items: [{ homeTeam: 'Arsenal', awayTeam: 'Chelsea', league: 'Premier League', kickoffTime: '2026-11-29T20:00:00.000Z', pick: 'Home Win', odds: 1.85, analysis: '', prediction: 'Home Win' }],
    };

    const req = makeRequest(body);
    const res = await createPrediction(req);
    expect(res.status).toBe(500);
  });
});
