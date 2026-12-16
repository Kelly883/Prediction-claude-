import { NextRequest, NextResponse } from 'next/server';
import { verifyAccessToken } from '@/lib/auth';
import { buildContentSecurityPolicy, generateNonce } from '@/lib/csp';

// Runs on the Edge runtime (default for middleware) — verifyAccessToken uses
// `jose`, which works there, unlike bcryptjs/Prisma used elsewhere. This is
// a UX guard (redirect before rendering a page they can't use), not the
// actual security boundary — every API route still independently calls
// requireUser/requireAdmin server-side, since middleware alone is not
// sufficient authorization for the underlying data.
//
// It also issues the per-request CSP nonce (P1-01): Next.js reads the
// nonce from the Content-Security-Policy request header and stamps it on
// its inline hydration scripts. The same policy is set on the response so
// the browser enforces it. A static `script-src 'self'` header (the old
// next.config.js policy) blocked hydration entirely.
export async function middleware(req: NextRequest) {
  const nonce = generateNonce();
  const csp = buildContentSecurityPolicy(nonce);

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-nonce', nonce);
  // Next.js extracts the nonce for its generated scripts from this header.
  requestHeaders.set('Content-Security-Policy', csp);

  const nextWithCsp = () => {
    const res = NextResponse.next({ request: { headers: requestHeaders } });
    res.headers.set('Content-Security-Policy', csp);
    return res;
  };

  const token = req.cookies.get('access_token')?.value;
  const payload = token ? await verifyAccessToken(token) : null;

  const path = req.nextUrl.pathname;

  // 1. Admin paths:
  // Non-logged in visitors get redirected to login with next param
  // Logged-in non-admins (regular users) are barred and redirected to /dashboard
  if (path.startsWith('/admin')) {
    if (!payload) {
      const loginUrl = new URL('/login', req.url);
      loginUrl.searchParams.set('next', path);
      return NextResponse.redirect(loginUrl);
    }
    if (payload.role !== 'admin' && payload.role !== 'superadmin') {
      return NextResponse.redirect(new URL('/dashboard', req.url));
    }
  }

  // 2. Member dashboard paths:
  // Non-logged in visitors get redirected to login with next param
  // Logged-in admins/superadmins are barred and redirected to /admin
  if (path.startsWith('/dashboard')) {
    if (!payload) {
      const loginUrl = new URL('/login', req.url);
      loginUrl.searchParams.set('next', path);
      return NextResponse.redirect(loginUrl);
    }
    if (payload.role === 'admin' || payload.role === 'superadmin') {
      return NextResponse.redirect(new URL('/admin', req.url));
    }
  }

  // 3. Register page: redirect already logged-in users to their respective
  // home (no ambiguity here — nobody wants to see a signup form while
  // already authenticated). /login is deliberately NOT included here
  // anymore: it used to silently bounce an already-authenticated visitor
  // straight to their dashboard before the login page ever rendered, with
  // no visible indication of what happened and no way to sign in as a
  // different account short of finding logout separately. The login page
  // itself now handles this case explicitly (shows who you're signed in as,
  // with a clear option to continue or log out and use different
  // credentials) instead of it happening invisibly at the edge.
  if (path === '/register' && payload) {
    if (payload.role === 'admin' || payload.role === 'superadmin') {
      return NextResponse.redirect(new URL('/admin', req.url));
    }
    return NextResponse.redirect(new URL('/dashboard', req.url));
  }

  return nextWithCsp();
}

export const config = {
  // Run on page routes so every HTML response carries the nonce CSP.
  // Exclude API routes (JSON, no scripts), Next static/image assets, and
  // PWA/static files, which neither need nor benefit from a nonce.
  matcher: [
    '/((?!api|_next/static|_next/image|favicon.ico|sw.js|manifest.json|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|xml|txt)$).*)',
  ],
};
