import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { NextRequest } from 'next/server';

describe('Rate Limiting Architecture & Fail-Closed Policies', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('fails closed (throws 503) for security-critical AUTH limiter when Redis fails', async () => {
    const { checkRateLimit } = await import('@/lib/ratelimit');
    const brokenLimiter = {
      limit: vi.fn().mockRejectedValue(new Error('Redis connection timed out')),
      failClosed: true,
    } as any;

    await expect(checkRateLimit(brokenLimiter, '127.0.0.1')).rejects.toThrow(
      'Security service temporarily unavailable. Please try again shortly.',
    );
    await expect(checkRateLimit(brokenLimiter, '127.0.0.1')).rejects.toMatchObject({
      status: 503,
    });
  });

  it('fails closed when checking by policy string (AUTH, PAYMENT, ADMIN)', async () => {
    const { checkRateLimit } = await import('@/lib/ratelimit');
    const brokenAuthLimiter = {
      limit: vi.fn().mockRejectedValue(new Error('Redis down')),
      failClosed: true,
    } as any;

    await expect(
      checkRateLimit(brokenAuthLimiter, ['192.168.1.1', 'email:test@example.com'], { failClosed: true }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('fails open for unauthenticated PUBLIC endpoints when Redis fails', async () => {
    const { checkRateLimit } = await import('@/lib/ratelimit');
    const brokenPublicLimiter = {
      limit: vi.fn().mockRejectedValue(new Error('Redis down')),
      failClosed: false,
    } as any;

    const allowed = await checkRateLimit(brokenPublicLimiter, '127.0.0.1');
    expect(allowed).toBe(true);
  });

  it('blocks request if ANY of the dual identifiers (IP or Email) exceeds rate limit', async () => {
    const { checkRateLimit } = await import('@/lib/ratelimit');
    const mockLimiter = {
      limit: vi.fn().mockImplementation(async (id: string) => {
        if (id === 'email:attacker@example.com') return { success: false };
        return { success: true };
      }),
    } as any;

    const allowed = await checkRateLimit(mockLimiter, ['192.168.1.1', 'email:attacker@example.com']);
    expect(allowed).toBe(false);
  });

  it('extracts sanitized client IP correctly and ignores invalid spoofed headers', async () => {
    const originalVercel = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
      vi.resetModules();
      const { getClientIp, normalizeIdentifier } = await import('@/lib/ratelimit');

      const reqWithForwarded = new NextRequest('http://localhost/api/auth/login', {
        headers: { 'x-forwarded-for': '203.0.113.195, 70.41.3.18, 150.172.238.178' },
      });
      expect(getClientIp(reqWithForwarded)).toBe('203.0.113.195');

      const reqWithRealIp = new NextRequest('http://localhost/api/auth/login', {
        headers: { 'x-real-ip': '198.51.100.42' },
      });
      // X-Real-IP is never trusted on Vercel — falls back to 127.0.0.1.
      expect(getClientIp(reqWithRealIp)).toBe('127.0.0.1');

      const reqWithInvalidHeader = new NextRequest('http://localhost/api/auth/login', {
        headers: { 'x-forwarded-for': 'invalid-ip-string' },
      });
      expect(getClientIp(reqWithInvalidHeader)).toBe('127.0.0.1');

      expect(normalizeIdentifier('email', '  User.Name+Test@Example.COM ')).toBe('email:user.name+test@example.com');
      expect(normalizeIdentifier('user', ' user-123 ')).toBe('user:user-123');
    } finally {
      if (originalVercel === undefined) {
        delete process.env.VERCEL;
      } else {
        process.env.VERCEL = originalVercel;
      }
    }
  });

  it('fails closed (503) for 2FA endpoints when rate limiter / Redis is down', async () => {
    const { checkRateLimit } = await import('@/lib/ratelimit');
    const brokenLimiter = {
      limit: vi.fn().mockRejectedValue(new Error('Redis connection down')),
      failClosed: true,
    } as any;

    await expect(checkRateLimit(brokenLimiter, ['127.0.0.1', 'user:user-123'])).rejects.toMatchObject({
      status: 503,
      message: 'Security service temporarily unavailable. Please try again shortly.',
    });
  });
});

describe('F-01/F-02: Trusted client IP and rate-limit identity', () => {
  const originalVercel = process.env.VERCEL;

  beforeEach(() => {
    // Reset VERCEL between tests so each test controls its own trust boundary.
    delete process.env.VERCEL;
  });

  afterAll(() => {
    // Restore original VERCEL value.
    if (originalVercel === undefined) {
      delete process.env.VERCEL;
    } else {
      process.env.VERCEL = originalVercel;
    }
  });

  it('does not trust arbitrary X-Forwarded-For when not behind trusted proxy', async () => {
    delete process.env.VERCEL;
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: { 'x-forwarded-for': '203.0.113.195' },
    });
    // Without Vercel, client-supplied forwarding headers are not trusted.
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('does not trust arbitrary X-Real-IP when not behind trusted proxy', async () => {
    delete process.env.VERCEL;
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: { 'x-real-ip': '198.51.100.42' },
    });
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('does not trust arbitrary CF-Connecting-IP when not behind trusted proxy', async () => {
    delete process.env.VERCEL;
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: { 'cf-connecting-ip': '192.0.2.55' },
    });
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('trusts X-Forwarded-For first entry when behind Vercel trusted proxy', async () => {
    process.env.VERCEL = '1';
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: { 'x-forwarded-for': '203.0.113.195, 70.41.3.18, 150.172.238.178' },
    });
    expect(getClientIp(req)).toBe('203.0.113.195');
  });

  it('ignores X-Real-IP when behind Vercel and X-Forwarded-For is absent', async () => {
    process.env.VERCEL = '1';
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: { 'x-real-ip': '198.51.100.42' },
    });
    // X-Real-IP is not trusted even on Vercel.
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('ignores CF-Connecting-IP when behind Vercel and X-Forwarded-For is absent', async () => {
    process.env.VERCEL = '1';
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: { 'cf-connecting-ip': '192.0.2.55' },
    });
    // CF-Connecting-IP is not trusted on Vercel (not part of verified contract).
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('Vercel: valid X-Forwarded-For wins over malicious X-Real-IP', async () => {
    process.env.VERCEL = '1';
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: {
        'x-forwarded-for': '203.0.113.195',
        'x-real-ip': '198.51.100.42',
      },
    });
    expect(getClientIp(req)).toBe('203.0.113.195');
  });

  it('Vercel: valid X-Forwarded-For wins over malicious CF-Connecting-IP', async () => {
    process.env.VERCEL = '1';
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: {
        'x-forwarded-for': '203.0.113.195',
        'cf-connecting-ip': '192.0.2.55',
      },
    });
    expect(getClientIp(req)).toBe('203.0.113.195');
  });

  it('Vercel: missing X-Forwarded-For ignores forged X-Real-IP', async () => {
    process.env.VERCEL = '1';
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: { 'x-real-ip': '198.51.100.42' },
    });
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('Vercel: missing X-Forwarded-For ignores forged CF-Connecting-IP', async () => {
    process.env.VERCEL = '1';
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: { 'cf-connecting-ip': '192.0.2.55' },
    });
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('Vercel: malformed X-Forwarded-For ignores forged secondary headers', async () => {
    process.env.VERCEL = '1';
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: {
        'x-forwarded-for': 'invalid-ip-string',
        'x-real-ip': '198.51.100.42',
        'cf-connecting-ip': '192.0.2.55',
      },
    });
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('Non-Vercel: forged values in all three headers are not trusted', async () => {
    delete process.env.VERCEL;
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: {
        'x-forwarded-for': '203.0.113.195',
        'x-real-ip': '198.51.100.42',
        'cf-connecting-ip': '192.0.2.55',
      },
    });
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('Missing headers: documented fallback 127.0.0.1 is returned', async () => {
    delete process.env.VERCEL;
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: {},
    });
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('Existing IP validation remains intact on Vercel', async () => {
    process.env.VERCEL = '1';
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    // Valid IPv4 returns as-is.
    expect(
      getClientIp(
        new NextRequest('http://localhost/api/auth/login', {
          headers: { 'x-forwarded-for': '203.0.113.195' },
        }),
      ),
    ).toBe('203.0.113.195');
    // Invalid IP is not accepted even with forged secondary headers.
    expect(
      getClientIp(
        new NextRequest('http://localhost/api/auth/login', {
          headers: {
            'x-forwarded-for': 'not-an-ip',
            'x-real-ip': '999.999.999.999',
          },
        }),
      ),
    ).toBe('127.0.0.1');
  });

  it('Existing IP validation remains intact off-Vercel', async () => {
    delete process.env.VERCEL;
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    // Even valid-looking forwarded IPs are not trusted off-Vercel.
    expect(
      getClientIp(
        new NextRequest('http://localhost/api/auth/login', {
          headers: { 'x-forwarded-for': '203.0.113.195' },
        }),
      ),
    ).toBe('127.0.0.1');
  });

  it('falls back to 127.0.0.1 when no valid forwarding header exists', async () => {
    delete process.env.VERCEL;
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const req = new NextRequest('http://localhost/api/auth/login', {
      headers: {},
    });
    expect(getClientIp(req)).toBe('127.0.0.1');
  });

  it('keeps rate-limit identity stable across requests (no free rotation)', async () => {
    delete process.env.VERCEL;
    vi.resetModules();
    const { getClientIp } = await import('@/lib/ratelimit');

    const ip1 = getClientIp(
      new NextRequest('http://localhost/api/auth/login', {
        headers: { 'x-forwarded-for': '1.2.3.4' },
      }),
    );
    const ip2 = getClientIp(
      new NextRequest('http://localhost/api/auth/login', {
        headers: { 'x-forwarded-for': '5.6.7.8' },
      }),
    );
    const ip3 = getClientIp(
      new NextRequest('http://localhost/api/auth/login', {
        headers: { 'x-real-ip': '9.9.9.9' },
      }),
    );
    // Without a trusted proxy, all requests fall back to the same identity.
    expect(ip1).toBe('127.0.0.1');
    expect(ip2).toBe('127.0.0.1');
    expect(ip3).toBe('127.0.0.1');
    expect(ip1).toBe(ip2);
    expect(ip2).toBe(ip3);
  });
});
