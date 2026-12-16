import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const db = vi.hoisted(() => ({
  plan: { findMany: vi.fn() },
  cmsSection: { findMany: vi.fn() },
  mediaAsset: { findUnique: vi.fn() },
  emailVerificationToken: { findUnique: vi.fn(async () => null) },
  user: {
    count: vi.fn(async () => 0),
    create: vi.fn(async ({ data }: any) => ({ id: 'admin-1', ...data })),
    findUnique: vi.fn(async () => null),
  },
  auditLog: { create: vi.fn(async ({ data }: any) => data) },
  $transaction: vi.fn(async (fn: any) => fn(db)),
}));

vi.mock('@/lib/prisma', () => ({ prisma: db }));

describe('JSON-LD serialization (XSS)', () => {
  it('escapes script-closing sequences and HTML metacharacters', async () => {
    const { serializeJsonLd } = await import('@/lib/seo/structured-data');
    const payload = {
      '@type': 'BreadcrumbList',
      name: '</script><script>alert(1)</script>',
      href: 'https://example.com/?a=1&b=<x>',
    };
    const serialized = serializeJsonLd(payload);

    expect(serialized).not.toContain('</script>');
    expect(serialized).not.toContain('<script>');
    expect(serialized).not.toContain('<x>');
    expect(serialized).toContain('\\u003c');
    expect(serialized).toContain('\\u003e');
    expect(serialized).toContain('\\u0026');
    // The output remains valid JSON.
    expect(JSON.parse(serialized)).toEqual(payload);
  });
});

describe('Audit log sanitization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('strips control characters, redacts secrets, and recurses into arrays', async () => {
    const { writeAudit } = await import('@/lib/audit');
    await writeAudit({
      action: 'test.event',
      metadata: {
        note: 'line1\r\nline2\u001b[31mFORGED\u001b[0m',
        password: 'super-secret',
        nested: { token: 'abc', value: 'ok' },
        list: [{ secret: 'nope', safe: 'yes\nvalue' }],
      },
    });

    const created = db.auditLog.create.mock.calls.at(-1)?.[0]?.data;
    expect(created.metadata.note).toBe('line1 line2[31mFORGED[0m');
    expect(created.metadata.password).toBeUndefined();
    expect(created.metadata.nested.token).toBeUndefined();
    expect(created.metadata.nested.value).toBe('ok');
    expect(created.metadata.list[0].secret).toBeUndefined();
    expect(created.metadata.list[0].safe).toBe('yes value');
  });
});

describe('Cron secret enforcement', () => {
  const original = process.env.CRON_SECRET;
  afterEach(() => {
    process.env.CRON_SECRET = original;
  });

  it('rejects a request with no Authorization header', async () => {
    process.env.CRON_SECRET = 'a'.repeat(32);
    const { requireCronSecret } = await import('@/lib/rbac');
    const req = new NextRequest('http://localhost/api/cron/x');
    await expect(requireCronSecret(req)).rejects.toThrow(/Unauthorized/);
  });

  it('rejects an invalid secret and accepts a valid one', async () => {
    process.env.CRON_SECRET = 'a'.repeat(32);
    const { requireCronSecret } = await import('@/lib/rbac');

    const bad = new NextRequest('http://localhost/api/cron/x', {
      headers: { authorization: `Bearer ${'b'.repeat(32)}` },
    });
    await expect(requireCronSecret(bad)).rejects.toThrow(/Unauthorized/);

    const good = new NextRequest('http://localhost/api/cron/x', {
      headers: { authorization: `Bearer ${'a'.repeat(32)}` },
    });
    await expect(requireCronSecret(good)).resolves.toBeUndefined();
  });
});

describe('Public plans response allowlist', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.plan.findMany.mockResolvedValue([]);
  });

  it('selects only customer-facing plan fields', async () => {
    const { GET } = await import('@/app/api/plans/route');
    const req = new NextRequest('http://localhost/api/plans');
    const res = await GET(req);
    expect(res.status).toBe(200);

    const select = db.plan.findMany.mock.calls.at(-1)?.[0]?.select;
    expect(select).toMatchObject({
      id: true,
      name: true,
      durationDays: true,
      priceNGN: true,
      priceUSDOverride: true,
      currency: true,
      accessScope: true,
      categoryIds: true,
    });
    expect(select.fxMarkupPercent).toBeUndefined();
  });
});

describe('Public CMS response allowlist', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.cmsSection.findMany.mockResolvedValue([]);
  });

  it('rejects malformed page identifiers before querying the DB', async () => {
    const { GET } = await import('@/app/api/cms/[page]/route');
    const req = new NextRequest('http://localhost/api/cms/..%2f..%2fetc');
    const res = await GET(req, { params: Promise.resolve({ page: '../../etc' }) });
    expect(res.status).toBe(400);
    expect(db.cmsSection.findMany).not.toHaveBeenCalled();
  });

  it('selects only public CMS fields and excludes editor identity', async () => {
    const { GET } = await import('@/app/api/cms/[page]/route');
    const req = new NextRequest('http://localhost/api/cms/home');
    const res = await GET(req, { params: Promise.resolve({ page: 'home' }) });
    expect(res.status).toBe(200);

    const select = db.cmsSection.findMany.mock.calls.at(-1)?.[0]?.select;
    expect(select).toMatchObject({ id: true, page: true, key: true, content: true, updatedAt: true });
    expect(select.updatedById).toBeUndefined();
  });
});

describe('Media storage path containment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects storage keys that escape the storage root', async () => {
    db.mediaAsset.findUnique.mockResolvedValue({ id: 'media-1', postId: 'post-1', storageKey: '../../.env' });
    const { getMediaBuffer } = await import('@/lib/media');
    await expect(getMediaBuffer('media-1')).rejects.toThrow(/Invalid storage key/i);
  });
});

describe('Admin setup production fail-closed', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAllow = process.env.ALLOW_ADMIN_BOOTSTRAP_WITHOUT_SECRET;
  const originalSecret = process.env.ADMIN_BOOTSTRAP_SECRET;

  afterEach(() => {
    (process.env as any).NODE_ENV = originalNodeEnv;
    if (originalAllow === undefined) delete process.env.ALLOW_ADMIN_BOOTSTRAP_WITHOUT_SECRET;
    else process.env.ALLOW_ADMIN_BOOTSTRAP_WITHOUT_SECRET = originalAllow;
    if (originalSecret === undefined) delete process.env.ADMIN_BOOTSTRAP_SECRET;
    else process.env.ADMIN_BOOTSTRAP_SECRET = originalSecret;
  });

  it('ignores ALLOW_ADMIN_BOOTSTRAP_WITHOUT_SECRET in production', async () => {
    (process.env as any).NODE_ENV = 'production';
    delete process.env.ADMIN_BOOTSTRAP_SECRET;
    process.env.ALLOW_ADMIN_BOOTSTRAP_WITHOUT_SECRET = 'true';

    const { GET } = await import('@/app/api/auth/admin-setup/route');
    const res = await GET(new NextRequest('http://localhost/api/auth/admin-setup'));
    const body = await res.json();
    expect(body.isSetupAvailable).toBe(false);
  });
});

describe('Superadmin bootstrap secret gate', () => {
  const originalBot = process.env.ADMIN_BOOTSTRAP_SECRET;
  const originalAllow = process.env.ALLOW_ADMIN_BOOTSTRAP_WITHOUT_SECRET;
  const originalTotp = process.env.TOTP_ENCRYPTION_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    db.user.count.mockResolvedValue(0);
    db.user.findUnique.mockResolvedValue(null);
    process.env.ADMIN_BOOTSTRAP_SECRET = 'bootstrap-secret-for-test-32chars!!';
    delete process.env.ALLOW_ADMIN_BOOTSTRAP_WITHOUT_SECRET;
    process.env.TOTP_ENCRYPTION_KEY = 'b'.repeat(64);
  });

  afterEach(() => {
    if (originalBot === undefined) delete process.env.ADMIN_BOOTSTRAP_SECRET;
    else process.env.ADMIN_BOOTSTRAP_SECRET = originalBot;
    if (originalAllow === undefined) delete process.env.ALLOW_ADMIN_BOOTSTRAP_WITHOUT_SECRET;
    else process.env.ALLOW_ADMIN_BOOTSTRAP_WITHOUT_SECRET = originalAllow;
    if (originalTotp === undefined) delete process.env.TOTP_ENCRYPTION_KEY;
    else process.env.TOTP_ENCRYPTION_KEY = originalTotp;
  });

  const makeReq = (headers?: Record<string, string>) =>
    new NextRequest('http://localhost/api/superadmin/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(headers ?? {}) },
      body: JSON.stringify({ name: 'Owner', email: 'owner@example.com', password: 'Str0ngPassword!' }),
    });

  it('rejects anonymous bootstrap when a secret is configured', async () => {
    const { POST } = await import('@/app/api/superadmin/setup/route');
    const res = await POST(makeReq());
    expect(res.status).toBe(403);
  });

  it('rejects a wrong bootstrap secret', async () => {
    const { POST } = await import('@/app/api/superadmin/setup/route');
    const res = await POST(makeReq({ 'x-admin-bootstrap-secret': 'wrong-secret-wrong-secret-32ch' }));
    expect(res.status).toBe(403);
  });

  it('accepts bootstrap with the configured secret', async () => {
    const { POST } = await import('@/app/api/superadmin/setup/route');
    const res = await POST(makeReq({ 'x-admin-bootstrap-secret': 'bootstrap-secret-for-test-32chars!!' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBeTruthy();
    expect(body.secret).toBeTruthy();
  });
});

describe('Verify-email failure responses do not echo account email', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.emailVerificationToken.findUnique.mockResolvedValue(null);
  });

  it('returns a generic invalid-token error with no email field', async () => {
    const { POST } = await import('@/app/api/auth/verify-email/route');
    const req = new NextRequest('http://localhost/api/auth/verify-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'does-not-exist-token' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.email).toBeUndefined();
    expect(body.error).toMatch(/invalid/i);
  });
});

describe('Admin routes reject anonymous callers', () => {
  it('GET /api/admin/users without a session returns 401', async () => {
    const { GET } = await import('@/app/api/admin/users/route');
    const res = await GET(new NextRequest('http://localhost/api/admin/users'));
    expect(res.status).toBe(401);
  });
});

describe('Encryption key strength and legacy rotation', () => {
  const KEYS = ['PAYMENT_TOKEN_ENCRYPTION_KEY', 'PAYMENT_TOKEN_ENCRYPTION_KEY_PREVIOUS', 'ENCRYPTION_KEY_PREVIOUS', 'ENCRYPTION_KEY'] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
  });

  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('rejects a current encryption key shorter than 32 characters', async () => {
    process.env.PAYMENT_TOKEN_ENCRYPTION_KEY = 'short-current-key-12345';
    delete process.env.PAYMENT_TOKEN_ENCRYPTION_KEY_PREVIOUS;
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    delete process.env.ENCRYPTION_KEY;
    const { encrypt } = await import('@/lib/encryption');
    expect(() => encrypt('payload', 'PAYMENT_TOKEN_ENCRYPTION_KEY')).toThrow(/too short/i);
  });

  it('decrypts legacy ciphertext via a previous key during rotation', async () => {
    const crypto = await import('crypto');
    const legacySecret = 'legacy-secret-20chars!';
    const legacyKey = crypto.createHash('sha256').update(legacySecret).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv, { authTagLength: 16 });
    const ct = cipher.update('legacy-plaintext', 'utf8', 'hex') + cipher.final('hex');
    const legacyCiphertext = `v1:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ct}`;

    process.env.PAYMENT_TOKEN_ENCRYPTION_KEY = 'c'.repeat(64);
    process.env.PAYMENT_TOKEN_ENCRYPTION_KEY_PREVIOUS = legacySecret;
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    delete process.env.ENCRYPTION_KEY;

    const { decrypt, encrypt } = await import('@/lib/encryption');
    expect(decrypt(legacyCiphertext, 'PAYMENT_TOKEN_ENCRYPTION_KEY')).toBe('legacy-plaintext');
    // New ciphertext must not be readable with the legacy key alone.
    const fresh = encrypt('fresh-data', 'PAYMENT_TOKEN_ENCRYPTION_KEY');
    process.env.PAYMENT_TOKEN_ENCRYPTION_KEY_PREVIOUS = 'wrong-previous-secret-32chars!!!';
    expect(() => decrypt(fresh, 'PAYMENT_TOKEN_ENCRYPTION_KEY')).not.toThrow();
    delete process.env.PAYMENT_TOKEN_ENCRYPTION_KEY;
    process.env.PAYMENT_TOKEN_ENCRYPTION_KEY = 'd'.repeat(64);
    expect(() => decrypt(fresh, 'PAYMENT_TOKEN_ENCRYPTION_KEY')).toThrow(/authentication tag/i);
  });
});
