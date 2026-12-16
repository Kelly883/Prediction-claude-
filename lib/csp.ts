/**
 * Content Security Policy construction (P1-01).
 *
 * The previous static policy in next.config.js used `script-src 'self'`,
 * which blocks the inline scripts Next.js App Router emits for hydration
 * (RSC payload / bootstrap) — client-side interaction was broken on every
 * route. The documented Next.js remedy is a per-request cryptographic
 * nonce: middleware generates it, Next.js stamps it onto its own inline
 * scripts, and `strict-dynamic` lets those trusted scripts load the
 * application's chunks while injected inline/third-party scripts without
 * the nonce remain blocked. No `unsafe-inline` for scripts.
 *
 * Edge-safe: uses only the Web Crypto global, no Node imports, so it can
 * run in middleware.
 */

export function generateNonce(): string {
  // 128 bits of entropy from the platform CSPRNG, base64-encoded per the
  // Next.js CSP guide. A fresh nonce per request is essential: reuse would
  // let an attacker who observes one response inject scripts into another.
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function buildContentSecurityPolicy(
  nonce: string,
  options: { isDevelopment?: boolean } = {},
): string {
  const isDevelopment = options.isDevelopment ?? process.env.NODE_ENV === 'development';

  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    // 'strict-dynamic' + nonce: only scripts carrying this response's nonce
    // (Next.js hydration/bootstrap) and scripts they load may execute.
    // 'self' is retained as a fallback for browsers without strict-dynamic
    // support; such browsers ignore it when strict-dynamic is present.
    // 'unsafe-eval' is required by Next.js HMR in development only.
    'script-src': [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(isDevelopment ? ["'unsafe-eval'"] : []),
    ],
    // Next.js/React inline style attributes require 'unsafe-inline' for
    // styles; style injection cannot execute script, and script-src above
    // remains nonce-only.
    'style-src': ["'self'", "'unsafe-inline'"],
    // Prediction media is served from S3/R2 signed URLs (https) and local
    // previews use data:/blob: URLs.
    'img-src': ["'self'", 'data:', 'blob:', 'https:'],
    'font-src': ["'self'", 'data:'],
    // Browser code only talks to same-origin APIs. Paystack/Flutterwave/FX
    // calls are server-side; checkout is a top-level navigation, not a
    // fetch, so no third-party connect-src entries are required. The
    // previous policy's `npm:` scheme and jsdelivr entries were removed.
    'connect-src': ["'self'", ...(isDevelopment ? ['ws:', 'wss:'] : [])],
    'worker-src': ["'self'"],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
    'upgrade-insecure-requests': [],
  };

  return Object.entries(directives)
    .map(([directive, values]) =>
      values.length > 0 ? `${directive} ${values.join(' ')}` : directive,
    )
    .join('; ');
}
