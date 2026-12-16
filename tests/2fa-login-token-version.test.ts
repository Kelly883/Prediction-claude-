import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import * as auth from '@/lib/auth';
import { authenticator } from 'otplib';

/**
 * NEW-01 regression tests: 2FA login-verify must issue refresh tokens bound to
 * the user's current tokenVersion so that stale tokens cannot be reused after
 * a forced re-login (e.g. after logout-all or password change).
 */
function makeFakeDb() {
  const users = new Map<string, any>();

  const db: any = {
    user: {
      findUniqueOrThrow: vi.fn(async ({ where }: any) => {
        const u = users.get(where.id);
        if (!u || u.deletedAt) throw new Error('User not found');
        return u;
      }),
    },
    twoFactorRecoveryCode: {
      findFirst: vi.fn(async () => null),
      update: vi.fn(async () => ({})),
    },
    _seedUser(user: any) {
      users.set(user.id, { tokenVersion: 0, twoFactorEnabled: false, emailVerifiedAt: new Date(), ...user });
    },
    _getTokenVersion: (id: string) => users.get(id)?.tokenVersion ?? 0,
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

vi.mock('@/lib/sessions', () => ({
  touchSession: vi.fn(),
}));

describe('NEW-01: 2FA login-verify binds refresh token to user.tokenVersion', () => {
  beforeEach(() => {
    mockRedisStore.clear();
    fakeDb = makeFakeDb();
  });

  it('issues a refresh token bound to tokenVersion 0 for a fresh 2FA user', async () => {
    const secret = authenticator.generateSecret();
    const token = authenticator.generate(secret);

    fakeDb._seedUser({
      id: 'user-2fa-1',
      email: '2fa1@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      twoFactorEnabled: true,
      twoFactorSecret: secret,
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/2fa/login-verify/route');

    const challenge = await auth.issueTwoFactorChallengeToken('user-2fa-1');

    const res = await POST(
      new NextRequest('http://localhost/api/auth/2fa/login-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: challenge, code: token }),
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe('user-2fa-1');
    expect(fakeDb._getTokenVersion('user-2fa-1')).toBe(0);

    const refreshToken = res.cookies.get('refresh_token')?.value;
    expect(refreshToken).toBeTruthy();
    const payload = await auth.verifyRefreshToken(refreshToken!);
    expect(payload?.sub).toBe('user-2fa-1');
    expect(payload?.tv).toBe(0);
  });

  it('issues a refresh token bound to the current tokenVersion when tv > 0', async () => {
    const secret = authenticator.generateSecret();
    const token = authenticator.generate(secret);

    fakeDb._seedUser({
      id: 'user-2fa-2',
      email: '2fa2@example.com',
      passwordHash: 'hash',
      tokenVersion: 7,
      role: 'user',
      twoFactorEnabled: true,
      twoFactorSecret: secret,
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/2fa/login-verify/route');

    const challenge = await auth.issueTwoFactorChallengeToken('user-2fa-2');

    const res = await POST(
      new NextRequest('http://localhost/api/auth/2fa/login-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: challenge, code: token }),
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe('user-2fa-2');

    const refreshToken = res.cookies.get('refresh_token')?.value;
    expect(refreshToken).toBeTruthy();
    const payload = await auth.verifyRefreshToken(refreshToken!);
    expect(payload?.sub).toBe('user-2fa-2');
    expect(payload?.tv).toBe(7);
  });

  it('rejects invalid 2FA codes without issuing a refresh token', async () => {
    const secret = authenticator.generateSecret();

    fakeDb._seedUser({
      id: 'user-2fa-3',
      email: '2fa3@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      twoFactorEnabled: true,
      twoFactorSecret: secret,
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/2fa/login-verify/route');

    const challenge = await auth.issueTwoFactorChallengeToken('user-2fa-3');

    const res = await POST(
      new NextRequest('http://localhost/api/auth/2fa/login-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: challenge, code: '000000' }),
      })
    );

    expect(res.status).toBe(400);

    const refreshToken = res.cookies.get('refresh_token')?.value;
    expect(refreshToken).toBeUndefined();
  });

  it('rejects expired challenge tokens without issuing a refresh token', async () => {
    fakeDb._seedUser({
      id: 'user-2fa-4',
      email: '2fa4@example.com',
      passwordHash: 'hash',
      tokenVersion: 0,
      role: 'user',
      twoFactorEnabled: true,
      twoFactorSecret: authenticator.generateSecret(),
      deletedAt: null,
    });

    const { POST } = await import('@/app/api/auth/2fa/login-verify/route');

    const res = await POST(
      new NextRequest('http://localhost/api/auth/2fa/login-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: 'expired-challenge-token', code: '123456' }),
      })
    );

    expect(res.status).toBe(401);

    const refreshToken = res.cookies.get('refresh_token')?.value;
    expect(refreshToken).toBeUndefined();
  });
});
