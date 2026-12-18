import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { hashPassword } from '@/lib/password';
import { checkRateLimit, adminLimiter, getClientIp } from '@/lib/ratelimit';
import { errorResponse, ApiError } from '@/lib/rbac';
import { AdminSetupSchema } from '@/lib/schemas';
import { writeAudit } from '@/lib/audit';
import { timingSafeStringEqual } from '@/lib/timing-safe';

export const runtime = 'nodejs';

/**
 * Secret-less bootstrap is a local/test convenience only. It must never be
 * honored in production, even if the env var is accidentally set — otherwise a
 * single misconfigured deployment would expose anonymous admin creation.
 */
function allowBootstrapWithoutSecret(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.ALLOW_ADMIN_BOOTSTRAP_WITHOUT_SECRET === 'true';
}

function verifyBootstrapSecret(req: NextRequest): boolean {
  const rawSecret = process.env.ADMIN_BOOTSTRAP_SECRET;
  const secret = rawSecret && rawSecret.length >= 32 ? rawSecret : undefined;
  if (!secret) {
    return allowBootstrapWithoutSecret();
  }

  const headerSecret =
    req.headers.get('x-admin-bootstrap-secret') ??
    req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');

  if (!headerSecret) return false;
  return timingSafeStringEqual(headerSecret, secret);
}

function isSerializationFailure(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === 'P2034');
}

const MAX_SETUP_ATTEMPTS = 3;

export async function GET(req: NextRequest) {
  try {
    if (!(await checkRateLimit(adminLimiter, getClientIp(req)))) {
      return NextResponse.json({ isSetupAvailable: false }, { status: 429 });
    }
    const hasSecretConfigured = (process.env.ADMIN_BOOTSTRAP_SECRET?.length ?? 0) >= 32;

    if (!hasSecretConfigured && !allowBootstrapWithoutSecret()) {
      return NextResponse.json({
        isSetupAvailable: false,
        message: 'Public admin setup is disabled. Use operator CLI.',
      });
    }

    const adminCount = await prisma.user.count({ where: { role: 'admin' } });
    const isSetupAvailable = adminCount === 0 && verifyBootstrapSecret(req);

    return NextResponse.json({
      isSetupAvailable,
    });
  } catch (err) {
    return NextResponse.json({ isSetupAvailable: false, error: 'Database unavailable' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);

  try {
    const allowed = await checkRateLimit(adminLimiter, ip);
    if (!allowed) {
      await writeAudit({
        action: 'auth.admin_bootstrap_rejected',
        metadata: { ip, reason: 'rate_limited' },
      });
      return NextResponse.json({ error: 'Too many attempts, try again shortly' }, { status: 429 });
    }

    // Enforce production bootstrap secret verification
    const isAuthorized = verifyBootstrapSecret(req);
    if (!isAuthorized) {
      await writeAudit({
        action: 'auth.admin_bootstrap_rejected',
        metadata: { ip, reason: 'unauthorized_bootstrap_secret' },
      });
      throw new ApiError(403, 'Admin setup requires a valid bootstrap secret.');
    }

    const { name, email, phone, password, country } = AdminSetupSchema.parse(await req.json());
    const passwordHash = await hashPassword(password);

    // ATOMIC CREATION & CONCURRENCY CONTROL:
    // A read-then-write at the default isolation level lets two concurrent
    // bootstrap requests both observe zero admins and both insert. Serializable
    // isolation makes PostgreSQL reject the second writer with a P2034
    // serialization failure, which we retry; the retry then observes the admin
    // created by the winner and is rejected without creating a second account.
    let admin: Awaited<ReturnType<typeof prisma.user.create>> | undefined;
    for (let attempt = 0; attempt < MAX_SETUP_ATTEMPTS; attempt++) {
      try {
        admin = await prisma.$transaction(
          async (db) => {
            const existingAdminCount = await db.user.count({ where: { role: 'admin' } });
            if (existingAdminCount > 0) {
              throw new ApiError(403, 'Administrator account has already been registered. Initial setup is deactivated.');
            }

            return db.user.create({
              data: {
                name,
                email,
                phone,
                passwordHash,
                country,
                role: 'admin',
              },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
        break;
      } catch (txErr) {
        if (isSerializationFailure(txErr) && attempt < MAX_SETUP_ATTEMPTS - 1) {
          continue;
        }
        throw txErr;
      }
    }

    if (!admin) {
      throw new ApiError(503, 'Admin setup could not complete. Please retry.');
    }

    // Do NOT auto-login — require the operator to set a password before
    // issuing a session. The client should redirect to /login after setup.
    const res = NextResponse.json({
      success: true,
      id: admin.id,
      name: admin.name,
      email: admin.email,
      role: admin.role,
      requirePasswordChange: true,
    });

    return res;
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) {
      await writeAudit({
        action: 'auth.admin_bootstrap_rejected',
        metadata: { ip, error: err.message },
      });
    }
    return errorResponse(err);
  }
}
