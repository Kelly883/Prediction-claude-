import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  hasSuperAdmin: vi.fn(),
  writeAudit: vi.fn(async () => {}), writeAuditStrict: vi.fn(async () => {}),
  setPending: vi.fn(async () => {}),
  findUniqueUser: vi.fn(async () => null),
}));

vi.mock('@/lib/ratelimit', () => ({
  checkRateLimit: mocks.checkRateLimit,
  bootstrapLimiter: { name: 'bootstrap' },
  getClientIp: () => '203.0.113.20',
}));
vi.mock('@/lib/superadmin-setup', () => ({
  hasSuperAdmin: mocks.hasSuperAdmin,
  setPending: mocks.setPending,
}));
vi.mock('@/lib/audit', () => ({ writeAudit: mocks.writeAudit }));
vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findUnique: mocks.findUniqueUser } },
}));
vi.mock('@/lib/password', () => ({ hashPassword: vi.fn(async () => 'hashed') }));
vi.mock('@/lib/twofactor', () => ({
  generateSecret: () => 'TESTSECRET',
  generateOtpAuthUri: () => 'otpauth://totp/test',
}));
vi.mock('@/lib/encryption', () => ({ encryptTotpSecret: () => 'enc' }));

function postRequest(secret?: string) {
  return new NextRequest('http://localhost:3000/api/superadmin/setup', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(secret ? { 'x-admin-bootstrap-secret': secret } : {}),
    },
    body: JSON.stringify({
      name: 'Root',
      email: 'root@example.com',
      password: 'Str0ngPassword',
    }),
  });
}

// P2-02 regression: failed bootstrap-secret checks used to return (with an
// audit write) before the rate limiter ran, so unauthenticated callers could
// bypass the bootstrap IP limit and generate unbounded audit rows.
describe('P2-02: superadmin bootstrap rate limiting', () => {
  const originalSecret = process.env.ADMIN_BOOTSTRAP_SECRET;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkRateLimit.mockResolvedValue(true);
    mocks.hasSuperAdmin.mockResolvedValue(false);
    process.env.ADMIN_BOOTSTRAP_SECRET = 'correct-bootstrap-secret-at-least-32';
  });

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.ADMIN_BOOTSTRAP_SECRET;
    else process.env.ADMIN_BOOTSTRAP_SECRET = originalSecret;
    (process.env as any).NODE_ENV = originalNodeEnv;
  });

  it('rate-limits before validating the secret: limiter rejection wins, no audit write', async () => {
    mocks.checkRateLimit.mockResolvedValue(false);
    const { POST } = await import('@/app/api/superadmin/setup/route');
    // Even a request with NO secret must hit the limiter first.
    const res = await POST(postRequest());
    expect(res.status).toBe(429);
    expect(mocks.checkRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.writeAudit).not.toHaveBeenCalled();
    expect(mocks.hasSuperAdmin).not.toHaveBeenCalled();
  });

  it('missing secret counts towards the limit and is rejected with 403', async () => {
    const { POST } = await import('@/app/api/superadmin/setup/route');
    const res = await POST(postRequest());
    expect(res.status).toBe(403);
    expect(mocks.checkRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.writeAudit).toHaveBeenCalledTimes(1);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain('correct-bootstrap-secret-at-least-32');
  });

  it('incorrect secret is rejected with 403 after rate limiting', async () => {
    const { POST } = await import('@/app/api/superadmin/setup/route');
    const res = await POST(postRequest('wrong-secret'));
    expect(res.status).toBe(403);
    expect(mocks.checkRateLimit).toHaveBeenCalledTimes(1);
  });

  it('repeated failed attempts are eventually rate limited', async () => {
    // Simulate the limiter allowing 3 then blocking (bootstrap policy).
    let count = 0;
    mocks.checkRateLimit.mockImplementation(async () => ++count <= 3);
    const { POST } = await import('@/app/api/superadmin/setup/route');
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await POST(postRequest('wrong'))).status);
    }
    expect(statuses).toEqual([403, 403, 403, 429, 429]);
    // Audit writes are bounded by the limiter, not by attacker volume.
    expect(mocks.writeAudit).toHaveBeenCalledTimes(3);
  });

  it('valid secret proceeds when no superadmin exists', async () => {
    const { POST } = await import('@/app/api/superadmin/setup/route');
    const res = await POST(postRequest('correct-bootstrap-secret-at-least-32'));
    expect(res.status).toBe(200);
    expect(mocks.setPending).toHaveBeenCalledTimes(1);
  });

  it('cannot create another superadmin once one exists, even with valid secret', async () => {
    mocks.hasSuperAdmin.mockResolvedValue(true);
    const { POST } = await import('@/app/api/superadmin/setup/route');
    const res = await POST(postRequest('correct-bootstrap-secret-at-least-32'));
    expect(res.status).toBe(404);
    expect(mocks.setPending).not.toHaveBeenCalled();
  });

  it('fails closed in production when no bootstrap secret is configured', async () => {
    delete process.env.ADMIN_BOOTSTRAP_SECRET;
    (process.env as any).NODE_ENV = 'production';
    const { POST } = await import('@/app/api/superadmin/setup/route');
    const res = await POST(postRequest('anything'));
    expect(res.status).toBe(403);
    expect(mocks.setPending).not.toHaveBeenCalled();
  });
});
