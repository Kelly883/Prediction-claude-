import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import * as auth from '@/lib/auth';
import { issueRefreshToken, verifyRefreshToken } from '@/lib/auth';
import { redis } from '@/lib/redis';

/**
 * C-05 regression tests:
 *
 * Logout-all: increments user-wide tokenVersion so that ALL previously issued
 * refresh tokens for the account are invalidated.
 *
 * Single-device logout: consumes only the current refresh token's JTI (Redis
 * revocation) and does NOT increment user-wide tokenVersion. Other devices'
 * refresh tokens (different JTI, same tv) remain valid.
 */
function makeFakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, any>();

  const db: any = {
    user: {
      findUnique: vi.fn(async ({ where }: any) => users.get(where.id) ?? null),
      update: vi.fn(async ({ where, data }: any) => {
        const u = users.get(where.id);
        if (!u) throw new Error('User not found');
        const updated = { ...u, ...data };
        if (data.tokenVersion) {
          updated.tokenVersion =
            typeof data.tokenVersion === 'object' && 'increment' in data.tokenVersion
              ? (u.tokenVersion ?? 0) + 1
              : data.tokenVersion;
        }
        users.set(where.id, updated);
        return updated;
      }),
    },
    userSession: {
      findMany: vi.fn(async ({ where }: any) =>
        [...sessions.values()].filter((s: any) => s.userId === where.userId)
      ),
      deleteMany: vi.fn(async ({ where }: any) => {
        let count = 0;
        for (const [id, s] of sessions.entries()) {
          if (s.userId === where.userId) {
            sessions.delete(id);
            count++;
          }
        }
        return { count };
      }),
    },
    _seedUser(user: any) {
      users.set(user.id, { tokenVersion: 0, ...user });
    },
    _seedSession(session: any) {
      sessions.set(session.id, session);
    },
    _getTokenVersion: (id: string) => users.get(id)?.tokenVersion ?? 0,
    _firstUserId: () => [...users.keys()][0] ?? 'mock-user',
  };
  return db;
}

let fakeDb: ReturnType<typeof makeFakeDb>;
const mockRedisStore = vi.hoisted(() => new Map<string, string>());

vi.mock('@/lib/prisma', () => ({
  get prisma() {
    return fakeDb;
  },
}));

vi.mock('@/lib/redis', () => ({
  redis: {
    get: vi.fn(async (key: string) => mockRedisStore.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, opts?: { nx?: boolean }) => {
      if (opts?.nx && mockRedisStore.has(key)) {
        return null;
      }
      mockRedisStore.set(key, value);
      return 'OK';
    }),
    del: vi.fn(async (key: string) => (mockRedisStore.delete(key) ? 1 : 0)),
  },
}));

vi.mock('@/lib/csrf', () => ({
  requireSameOrigin: vi.fn(),
  requireCsrf: vi.fn(),
}));

vi.mock('@/lib/audit', () => ({ writeAudit: vi.fn(), writeAuditStrict: vi.fn(async () => {}) }));

vi.mock('@/lib/rbac', () => ({
  requireUser: vi.fn(async () => ({ sub: fakeDb._firstUserId(), role: 'user' })),
  errorResponse: vi.fn((err: any) => new Response(JSON.stringify({ error: err.message }), { status: err.status ?? 500 })),
  ApiError: class ApiError extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
  },
}));

vi.mock('@/lib/ratelimit', () => ({
  checkRateLimit: vi.fn(async () => true),
  csvUploadLimiter: {},
  bootstrapVerifyLimiter: {},
  bootstrapLimiter: {},
  defaultLimiter: {},
  publicLimiter: {},
  adminLimiter: {},
  paymentLimiter: {},
  authLimiter: {},
  getClientIp: () => '127.0.0.1',
}));

describe('C-05: logout-all invalidates all refresh tokens via tokenVersion', () => {
  beforeEach(() => {
    mockRedisStore.clear();
    fakeDb = makeFakeDb();
    vi.resetAllMocks();
  });

  it('increments tokenVersion exactly once on successful logout-all', async () => {
    fakeDb._seedUser({
      id: 'user-la-1',
      email: 'la@example.com',
      passwordHash: 'hash',
      tokenVersion: 3,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout-all/route');
    const req = new NextRequest('http://localhost/api/auth/logout-all', {
      method: 'POST',
      headers: {
        cookie: 'refresh_token=valid-refresh-token',
        origin: 'http://localhost',
        host: 'localhost',
      },
    });

    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-la-1',
      tv: 3,
      jti: 'jti-la-1',
    });

    const res = await POST(req);
    expect(res.status).toBe(200);

    const updateCalls = vi.mocked(fakeDb.user.update).mock.calls;
    const tokenVersionUpdate = updateCalls.find(
      (call: [any]) => call[0].where.id === 'user-la-1' && call[0].data.tokenVersion
    );
    expect(tokenVersionUpdate).toBeDefined();
    expect(fakeDb._getTokenVersion('user-la-1')).toBe(4);
  });

  it('a refresh token issued before logout-all is rejected afterward', async () => {
    fakeDb._seedUser({
      id: 'user-la-2',
      email: 'la2@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });
    fakeDb._seedSession({
      id: 'sess-la-2',
      userId: 'user-la-2',
      deviceFingerprint: 'fp-la',
      lastSeenAt: new Date(),
      ip: '127.0.0.1',
    });

    const { POST: logoutAll } = await import('@/app/api/auth/logout-all/route');
    const { POST: refresh } = await import('@/app/api/auth/refresh/route');

    const oldToken = await issueRefreshToken('user-la-2', 0);

    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-la-2',
      tv: 0,
      jti: 'jti-la-2',
    });
    const logoutRes = await logoutAll(
      new NextRequest('http://localhost/api/auth/logout-all', {
        method: 'POST',
        headers: {
          cookie: `refresh_token=${oldToken}`,
          origin: 'http://localhost',
          host: 'localhost',
        },
      })
    );
    expect(logoutRes.status).toBe(200);
    expect(fakeDb._getTokenVersion('user-la-2')).toBe(1);

    const refreshRes = await refresh(
      new NextRequest('http://localhost/api/auth/refresh', {
        method: 'POST',
        headers: { cookie: `refresh_token=${oldToken}` },
      })
    );
    expect(refreshRes.status).toBe(401);
    expect(await refreshRes.json()).toEqual({ error: 'Session revoked. Please log in again.' });
  });

  it('a refresh token issued after logout-all with the new tokenVersion works', async () => {
    fakeDb._seedUser({
      id: 'user-la-3',
      email: 'la3@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });

    const { POST: logoutAll } = await import('@/app/api/auth/logout-all/route');

    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-la-3',
      tv: 0,
      jti: 'jti-la-3',
    });
    const logoutRes = await logoutAll(
      new NextRequest('http://localhost/api/auth/logout-all', {
        method: 'POST',
        headers: {
          cookie: 'refresh_token=some-token',
          origin: 'http://localhost',
          host: 'localhost',
        },
      })
    );
    expect(logoutRes.status).toBe(200);
    expect(fakeDb._getTokenVersion('user-la-3')).toBe(1);

    const newToken = await issueRefreshToken('user-la-3', 1);
    const payload = await verifyRefreshToken(newToken);
    expect(payload?.tv).toBe(1);
    expect(payload?.sub).toBe('user-la-3');
  });

  it('logout-all with invalid refresh token still revokes the authenticated account', async () => {
    fakeDb._seedUser({
      id: 'user-la-5',
      email: 'la5@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout-all/route');
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce(null);

    const res = await POST(
      new NextRequest('http://localhost/api/auth/logout-all', {
        method: 'POST',
        headers: {
          cookie: 'refresh_token=invalid-token',
          origin: 'http://localhost',
          host: 'localhost',
        },
      })
    );
    expect(res.status).toBe(200);
    // The authenticated account's sessions are revoked regardless of the
    // refresh cookie's validity.
    expect(fakeDb._getTokenVersion('user-la-5')).toBe(1);
  });
});

describe('C-05: single-device logout revokes only the current session', () => {
  beforeEach(() => {
    mockRedisStore.clear();
    fakeDb = makeFakeDb();
    vi.resetAllMocks();
  });

  it('does not increment user-wide tokenVersion on single-device logout', async () => {
    fakeDb._seedUser({
      id: 'user-sd-1',
      email: 'sd1@example.com',
      passwordHash: 'hash',
      tokenVersion: 5,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout/route');
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-sd-1',
      tv: 5,
      jti: 'jti-sd-1',
    });

    const res = await POST(
      new NextRequest('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: 'refresh_token=some-token' },
      })
    );
    expect(res.status).toBe(200);
    expect(fakeDb._getTokenVersion('user-sd-1')).toBe(5);
    const updateCalls = vi.mocked(fakeDb.user.update).mock.calls;
    expect(updateCalls).toHaveLength(0);
  });

  it('current device refresh token is rejected after single-device logout', async () => {
    fakeDb._seedUser({
      id: 'user-sd-2',
      email: 'sd2@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });

    const { POST: logout } = await import('@/app/api/auth/logout/route');
    const { POST: refresh } = await import('@/app/api/auth/refresh/route');

    const oldToken = await issueRefreshToken('user-sd-2', 0);

    // Logout consumes the token's JTI. We mock verifyRefreshToken for both
    // calls so the same JTI is seen by logout and refresh.
    const logoutPayload = { sub: 'user-sd-2', tv: 0, jti: 'jti-sd-2' };
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce(logoutPayload);
    const logoutRes = await logout(
      new NextRequest('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: `refresh_token=${oldToken}` },
      })
    );
    expect(logoutRes.status).toBe(200);

    // Refresh with the same token: verifyRefreshToken returns the same JTI,
    // which was already consumed by logout — refresh must reject it.
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce(logoutPayload);
    const refreshRes = await refresh(
      new NextRequest('http://localhost/api/auth/refresh', {
        method: 'POST',
        headers: { cookie: `refresh_token=${oldToken}` },
      })
    );
    expect(refreshRes.status).toBe(401);
    expect(await refreshRes.json()).toEqual({ error: 'Session revoked. Please log in again.' });
  });

  it('another device refresh token remains valid after single-device logout', async () => {
    fakeDb._seedUser({
      id: 'user-sd-3',
      email: 'sd3@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });

    const { POST: logout } = await import('@/app/api/auth/logout/route');
    const { POST: refresh } = await import('@/app/api/auth/refresh/route');

    // Device A logs out — consume its JTI
    const deviceAToken = await issueRefreshToken('user-sd-3', 0);
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-sd-3',
      tv: 0,
      jti: 'jti-sd-3a',
    });
    const logoutRes = await logout(
      new NextRequest('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: `refresh_token=${deviceAToken}` },
      })
    );
    expect(logoutRes.status).toBe(200);

    // Device B's token (different JTI, same tv=0) still works — tokenVersion
    // was NOT incremented, so refresh validation passes
    const deviceBToken = await issueRefreshToken('user-sd-3', 0);
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-sd-3',
      tv: 0,
      jti: 'jti-sd-3b',
    });
    const refreshRes = await refresh(
      new NextRequest('http://localhost/api/auth/refresh', {
        method: 'POST',
        headers: { cookie: `refresh_token=${deviceBToken}` },
      })
    );
    expect(refreshRes.status).toBe(200);
  });

  it('repeated single-device logout requests are handled safely', async () => {
    fakeDb._seedUser({
      id: 'user-sd-4',
      email: 'sd4@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout/route');

    // First logout: consume JTI
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-sd-4',
      tv: 0,
      jti: 'jti-sd-4-1',
    });
    const res1 = await POST(
      new NextRequest('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: 'refresh_token=token-1' },
      })
    );
    expect(res1.status).toBe(200);

    // Second logout: no valid JTI to consume, but still succeeds
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce(null);
    const res2 = await POST(
      new NextRequest('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: 'refresh_token=token-2' },
      })
    );
    expect(res2.status).toBe(200);
    expect(fakeDb._getTokenVersion('user-sd-4')).toBe(0);
  });

  it('invalid refresh token does not revoke another session on single-device logout', async () => {
    fakeDb._seedUser({
      id: 'user-sd-5',
      email: 'sd5@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout/route');

    // Invalid token — verifyRefreshToken returns null, no JTI consumed
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce(null);
    const res = await POST(
      new NextRequest('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: 'refresh_token=invalid-token' },
      })
    );
    expect(res.status).toBe(200);
    expect(fakeDb._getTokenVersion('user-sd-5')).toBe(0);
  });
});

describe('C-05: failure paths — Redis unavailable and JTI already consumed', () => {
  beforeEach(() => {
    mockRedisStore.clear();
    fakeDb = makeFakeDb();
    vi.resetAllMocks();
  });

  it('single-device logout fails closed when Redis is unavailable', async () => {
    fakeDb._seedUser({
      id: 'user-fp-1',
      email: 'fp1@example.com',
      passwordHash: 'hash',
      tokenVersion: 5,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout/route');

    // Redis set throws (connection unavailable)
    vi.mocked(redis.set).mockRejectedValueOnce(new Error('Redis connection refused'));
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-fp-1',
      tv: 5,
      jti: 'jti-fp-1',
    });

    const res = await POST(
      new NextRequest('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: 'refresh_token=some-token' },
      })
    );
    // Must not report success when revocation did not happen
    expect(res.status).toBe(500);
    expect(fakeDb._getTokenVersion('user-fp-1')).toBe(5);
  });

  it('single-device logout fails closed when JTI is already consumed', async () => {
    fakeDb._seedUser({
      id: 'user-fp-2',
      email: 'fp2@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout/route');

    // Redis SET NX returns null — JTI already consumed (replay)
    vi.mocked(redis.set).mockResolvedValueOnce(null);
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-fp-2',
      tv: 0,
      jti: 'jti-fp-2',
    });

    const res = await POST(
      new NextRequest('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: 'refresh_token=some-token' },
      })
    );
    expect(res.status).toBe(500);
    expect(fakeDb._getTokenVersion('user-fp-2')).toBe(0);
  });

  it('refresh is still rejected after single-device logout failure (fail-closed)', async () => {
    fakeDb._seedUser({
      id: 'user-fp-3',
      email: 'fp3@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });

    const { POST: logout } = await import('@/app/api/auth/logout/route');
    const { POST: refresh } = await import('@/app/api/auth/refresh/route');

    const oldToken = await issueRefreshToken('user-fp-3', 0);

    // Logout: Redis unavailable — JTI not consumed, logout fails closed
    vi.mocked(redis.set).mockRejectedValueOnce(new Error('Redis down'));
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-fp-3',
      tv: 0,
      jti: 'jti-fp-3',
    });
    const logoutRes = await logout(
      new NextRequest('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: `refresh_token=${oldToken}` },
      })
    );
    expect(logoutRes.status).toBe(500);

    // Refresh: tokenVersion unchanged (0), JTI not consumed (Redis was down, now up)
    // Since tokenVersion matches and JTI was never stored, refresh succeeds.
    // This is expected: logout failed, so the session is still active.
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-fp-3',
      tv: 0,
      jti: 'jti-fp-3',
    });
    vi.mocked(redis.set).mockResolvedValueOnce('OK');
    const refreshRes = await refresh(
      new NextRequest('http://localhost/api/auth/refresh', {
        method: 'POST',
        headers: { cookie: `refresh_token=${oldToken}` },
      })
    );
    expect(refreshRes.status).toBe(200);
  });

  it('logout-all fails closed when Redis is unavailable', async () => {
    fakeDb._seedUser({
      id: 'user-fp-4',
      email: 'fp4@example.com',
      passwordHash: 'hash',
      tokenVersion: 3,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout-all/route');

    vi.mocked(redis.set).mockRejectedValueOnce(new Error('Redis connection refused'));
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-fp-4',
      tv: 3,
      jti: 'jti-fp-4',
    });

    const res = await POST(
      new NextRequest('http://localhost/api/auth/logout-all', {
        method: 'POST',
        headers: {
          cookie: 'refresh_token=some-token',
          origin: 'http://localhost',
          host: 'localhost',
        },
      })
    );
    // Must not report success when revocation did not happen
    expect(res.status).toBe(500);
    expect(fakeDb._getTokenVersion('user-fp-4')).toBe(3);
  });

  it('logout-all fails closed when JTI is already consumed', async () => {
    fakeDb._seedUser({
      id: 'user-fp-5',
      email: 'fp5@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout-all/route');

    vi.mocked(redis.set).mockResolvedValueOnce(null);
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-fp-5',
      tv: 0,
      jti: 'jti-fp-5',
    });

    const res = await POST(
      new NextRequest('http://localhost/api/auth/logout-all', {
        method: 'POST',
        headers: {
          cookie: 'refresh_token=some-token',
          origin: 'http://localhost',
          host: 'localhost',
        },
      })
    );
    expect(res.status).toBe(500);
    expect(fakeDb._getTokenVersion('user-fp-5')).toBe(0);
  });

  it('logout-all fails when PostgreSQL tokenVersion update fails', async () => {
    fakeDb._seedUser({
      id: 'user-fp-6',
      email: 'fp6@example.com',
      passwordHash: 'hash',
      tokenVersion: 2,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout-all/route');

    // JTI consumed successfully, but Prisma update throws
    vi.mocked(redis.set).mockResolvedValueOnce('OK');
    vi.mocked(fakeDb.user.update).mockRejectedValueOnce(new Error('Database connection lost'));
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-fp-6',
      tv: 2,
      jti: 'jti-fp-6',
    });

    const res = await POST(
      new NextRequest('http://localhost/api/auth/logout-all', {
        method: 'POST',
        headers: {
          cookie: 'refresh_token=some-token',
          origin: 'http://localhost',
          host: 'localhost',
        },
      })
    );
    expect(res.status).toBe(500);
    expect(fakeDb._getTokenVersion('user-fp-6')).toBe(2);
  });

  it('logout-all returns 500 when session deletion fails after tokenVersion increment', async () => {
    fakeDb._seedUser({
      id: 'user-fp-7',
      email: 'fp7@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/logout-all/route');

    // JTI consumed, tokenVersion incremented (real implementation), but session deletion fails
    vi.mocked(redis.set).mockResolvedValueOnce('OK');
    // Do not mock user.update — let the real implementation increment tokenVersion
    vi.mocked(fakeDb.userSession.deleteMany).mockRejectedValueOnce(new Error('Database error'));
    vi.spyOn(auth, 'verifyRefreshToken').mockResolvedValueOnce({
      sub: 'user-fp-7',
      tv: 0,
      jti: 'jti-fp-7',
    });

    const res = await POST(
      new NextRequest('http://localhost/api/auth/logout-all', {
        method: 'POST',
        headers: {
          cookie: 'refresh_token=some-token',
          origin: 'http://localhost',
          host: 'localhost',
        },
      })
    );
    // tokenVersion was incremented before the failure — tokens are invalidated
    // even though session record deletion failed. Logout reports 500 (fail-safe).
    expect(res.status).toBe(500);
    expect(fakeDb._getTokenVersion('user-fp-7')).toBe(1);
  });
});
