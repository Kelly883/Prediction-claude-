import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { verifyAccessToken, AccessTokenPayload } from './auth';
import { prisma } from './prisma';
import { PERMISSIONS, type Permission } from './permissions';
import { timingSafeStringEqual } from './timing-safe';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface AuthenticatedUser extends AccessTokenPayload {
  permissions?: string[];
}

/**
 * Route handlers call this first. Throws ApiError(401) if there's no valid
 * session — the caller's try/catch (see lib/handler.ts) turns that into a
 * proper JSON error response. This replaces NestJS's JwtAuthGuard.
 */
export async function requireUser(req: NextRequest): Promise<AccessTokenPayload> {
  const token = req.cookies.get('access_token')?.value;
  if (!token) throw new ApiError(401, 'Missing session');

  const payload = await verifyAccessToken(token);
  if (!payload) throw new ApiError(401, 'Invalid or expired session');

  const record = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: { deletedAt: true, role: true, tokenVersion: true },
  });

  if (!record || record.deletedAt) {
    throw new ApiError(403, 'Account has been deactivated');
  }

  // Session revocation: password reset/change and logout-all increment
  // tokenVersion; access tokens issued before that must stop working
  // immediately, not at their 15-minute expiry.
  if (
    typeof payload.tv === 'number' &&
    typeof record.tokenVersion === 'number' &&
    payload.tv !== record.tokenVersion
  ) {
    throw new ApiError(401, 'Session has been revoked');
  }

  // Role is read from the database, not trusted from the JWT, so demotion
  // takes effect immediately.
  return { ...payload, role: record.role ?? payload.role };
}


/**
 * Central admin-mutation policy: every non-GET admin/superadmin operation
 * requires 2FA-enabled account and is rate-limited per admin+IP. Previously
 * most mutations used requirePermission without 2FA, so an admin who never
 * enabled 2FA (or a stolen session) could create plans, grant access, edit
 * content, unlock/restore users, etc.
 */
async function enforceAdminMutationPolicy(
  req: NextRequest,
  user: AccessTokenPayload,
  twoFactorEnabled: boolean | undefined
): Promise<void> {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  if (!twoFactorEnabled) {
    throw new ApiError(403, 'Admin account requires two-factor authentication');
  }
  if (process.env.NODE_ENV === 'test') return;
  const { checkRateLimit, adminLimiter, getClientIp } = await import('./ratelimit');
  if (!(await checkRateLimit(adminLimiter, [getClientIp(req), `admin:${user.sub}`]))) {
    throw new ApiError(429, 'Too many requests, try again shortly');
  }
}

/** Replaces NestJS's RolesGuard + @Roles('admin'). Superadmin is also allowed. */
export async function requireAdmin(req: NextRequest): Promise<AuthenticatedUser> {
  const user = await requireUser(req);
  if (user.role !== 'admin' && user.role !== 'superadmin') {
    throw new ApiError(403, 'Insufficient permissions');
  }
  const record = await prisma.user.findUnique({
    where: { id: user.sub },
    select: { permissions: true, twoFactorEnabled: true },
  });
  await enforceAdminMutationPolicy(req, user, record?.twoFactorEnabled);
  return { ...user, permissions: record?.permissions ?? [] };
}

/**
 * Requires admin or superadmin access AND enforces 2FA for admin accounts.
 * Use for sensitive admin operations.
 */
export async function requireAdminWith2FA(req: NextRequest): Promise<AuthenticatedUser> {
  const admin = await requireAdmin(req);
  const user = await prisma.user.findUnique({ where: { id: admin.sub }, select: { twoFactorEnabled: true } });
  if (!user?.twoFactorEnabled) {
    throw new ApiError(403, 'Admin account requires two-factor authentication');
  }
  return admin;
}

/** Requires superadmin role AND enforces 2FA for superadmin accounts. */
export async function requireSuperAdmin(req: NextRequest): Promise<AuthenticatedUser> {
  const user = await requireUser(req);
  if (user.role !== 'superadmin') {
    throw new ApiError(403, 'Super admin access required');
  }
  const record = await prisma.user.findUnique({
    where: { id: user.sub },
    select: { permissions: true, twoFactorEnabled: true },
  });
  if (!record?.twoFactorEnabled) {
    throw new ApiError(403, 'Admin account requires two-factor authentication');
  }
  await enforceAdminMutationPolicy(req, user, record.twoFactorEnabled);
  return { ...user, permissions: record?.permissions ?? [] };
}

/** Requires a specific permission. Superadmin bypasses all checks. */
export async function requirePermission(req: NextRequest, permission: Permission): Promise<AuthenticatedUser> {
  const user = await requireUser(req);
  if (user.role === 'superadmin') {
    const record = await prisma.user.findUnique({
      where: { id: user.sub },
      select: { permissions: true, twoFactorEnabled: true },
    });
    await enforceAdminMutationPolicy(req, user, record?.twoFactorEnabled);
    return { ...user, permissions: record?.permissions ?? [] };
  }
  if (user.role !== 'admin') {
    throw new ApiError(403, 'Insufficient permissions');
  }
  const record = await prisma.user.findUnique({
    where: { id: user.sub },
    select: { permissions: true, twoFactorEnabled: true },
  });
  if (!record?.permissions.includes(permission)) {
    throw new ApiError(403, `Missing permission: ${permission}`);
  }
  await enforceAdminMutationPolicy(req, user, record.twoFactorEnabled);
  return { ...user, permissions: record.permissions };
}

/** Requires a specific permission AND enforces 2FA for admin accounts. */
export async function requirePermissionWith2FA(req: NextRequest, permission: Permission): Promise<AuthenticatedUser> {
  const user = await requireUser(req);
  if (user.role === 'superadmin') {
    const record = await prisma.user.findUnique({
      where: { id: user.sub },
      select: { permissions: true, twoFactorEnabled: true },
    });
    if (!record?.twoFactorEnabled) {
      throw new ApiError(403, 'Admin account requires two-factor authentication');
    }
    await enforceAdminMutationPolicy(req, user, record.twoFactorEnabled);
    return { ...user, permissions: record?.permissions ?? [] };
  }
  if (user.role !== 'admin') {
    throw new ApiError(403, 'Insufficient permissions');
  }
  const record = await prisma.user.findUnique({
    where: { id: user.sub },
    select: { permissions: true, twoFactorEnabled: true },
  });
  if (!record?.permissions.includes(permission)) {
    throw new ApiError(403, `Missing permission: ${permission}`);
  }
  if (!record?.twoFactorEnabled) {
    throw new ApiError(403, 'Admin account requires two-factor authentication');
  }
  await enforceAdminMutationPolicy(req, user, record.twoFactorEnabled);
  return { ...user, permissions: record.permissions };
}

/** Check if a user has a specific permission. Superadmin always has all permissions. */
export function hasPermission(user: { role: string; permissions: string[] }, permission: Permission): boolean {
  if (user.role === 'superadmin') return true;
  return user.permissions.includes(permission);
}

/**
 * Verifies the `Authorization: Bearer <CRON_SECRET>` header used by Vercel
 * Cron and any operator-triggered invocation. Fails closed (401) when the
 * server secret is absent, when the header is missing, or when it does not
 * match — and compares in constant time so the secret cannot be guessed
 * byte-by-byte. Never rely on route obscurity for scheduled jobs.
 */
export async function requireCronSecret(req: NextRequest): Promise<void> {
  // Rate-limit before secret comparison so a short/weak secret cannot be
  // brute-forced against endpoints that move money (renewal charges).
  if (process.env.NODE_ENV !== 'test') {
    const { checkRateLimit, authLimiter, getClientIp } = await import('./ratelimit');
    if (!(await checkRateLimit(authLimiter, [getClientIp(req), 'cron']))) {
      throw new ApiError(429, 'Too many requests');
    }
  }
  if (false) {
    throw new ApiError(429, 'Too many requests');
  }
  const secret = process.env.CRON_SECRET;
  const header = req.headers.get('authorization');
  const expected = secret ? `Bearer ${secret}` : '';
  // Enforce minimum strength here too: env schema validation is lazy and
  // this path previously read the raw variable unchecked.
  if (!secret || secret.length < 32 || !header || !timingSafeStringEqual(header, expected)) {
    throw new ApiError(401, 'Unauthorized');
  }
}

/** Optional auth — used by routes that behave differently for logged-out visitors. */
export async function optionalUser(req: NextRequest): Promise<AccessTokenPayload | null> {
  const token = req.cookies.get('access_token')?.value;
  if (!token) return null;
  const payload = await verifyAccessToken(token);
  if (!payload) return null;
  const record = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: { deletedAt: true },
  });
  if (!record || record.deletedAt) return null;
  return payload;
}

export function errorResponse(err: unknown): NextResponse {
  if (err instanceof ApiError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  if (err instanceof ZodError) {
    const message = err.issues.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ');
    return NextResponse.json({ error: message }, { status: 400 });
  }
  console.error({ message: err instanceof Error ? err.message : String(err), status: 500 });
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
}

