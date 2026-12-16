import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { buildContentSecurityPolicy, generateNonce } from '@/lib/csp';
import { middleware } from '@/middleware';

// P1-01 regression: the old static `script-src 'self'` policy blocked
// Next.js App Router inline hydration scripts. The nonce policy must allow
// Next's own scripts (via nonce + strict-dynamic) while keeping injected
// inline/third-party scripts blocked.
describe('P1-01: nonce-based CSP', () => {
  it('generates unique, sufficiently long nonces', () => {
    const nonces = new Set(Array.from({ length: 100 }, () => generateNonce()));
    expect(nonces.size).toBe(100);
    for (const nonce of nonces) {
      // 16 random bytes, base64-encoded.
      expect(Buffer.from(nonce, 'base64')).toHaveLength(16);
    }
  });

  it('allows nonce scripts with strict-dynamic and no unsafe-inline scripts', () => {
    const csp = buildContentSecurityPolicy('testnonce123', { isDevelopment: false });
    const scriptSrc = csp.split(';').find((d) => d.trim().startsWith('script-src'))!;
    expect(scriptSrc).toContain("'nonce-testnonce123'");
    expect(scriptSrc).toContain("'strict-dynamic'");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
  });

  it('only adds unsafe-eval in development (Next.js HMR)', () => {
    const dev = buildContentSecurityPolicy('n', { isDevelopment: true });
    expect(dev).toContain("'unsafe-eval'");
    const prod = buildContentSecurityPolicy('n', { isDevelopment: false });
    expect(prod).not.toContain("'unsafe-eval'");
  });

  it('locks down framing, objects, base-uri and connections', () => {
    const csp = buildContentSecurityPolicy('n', { isDevelopment: false });
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("worker-src 'self'");
    // Browser code only calls same-origin APIs; payment/FX providers are
    // contacted server-side, so no third-party connect-src is required.
    const connectSrc = csp.split(';').find((d) => d.trim().startsWith('connect-src'))!;
    expect(connectSrc.trim()).toBe("connect-src 'self'");
    expect(csp).not.toContain('npm:');
    expect(csp).not.toContain('jsdelivr');
  });

  it('middleware sets a fresh nonce CSP on page responses', async () => {
    const req1 = new NextRequest('http://localhost:3000/login');
    const res1 = await middleware(req1);
    const csp1 = res1.headers.get('content-security-policy');
    expect(csp1).toBeTruthy();
    const nonce1 = csp1!.match(/'nonce-([^']+)'/)?.[1];
    expect(nonce1).toBeTruthy();
    expect(csp1).toContain("'strict-dynamic'");

    const req2 = new NextRequest('http://localhost:3000/login');
    const res2 = await middleware(req2);
    const nonce2 = res2.headers.get('content-security-policy')!.match(/'nonce-([^']+)'/)?.[1];
    expect(nonce2).toBeTruthy();
    expect(nonce2).not.toBe(nonce1);
  });

  it('middleware still redirects anonymous users away from admin pages', async () => {
    const req = new NextRequest('http://localhost:3000/admin');
    const res = await middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/login');
  });
});
