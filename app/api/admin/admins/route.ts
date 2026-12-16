import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireSuperAdmin, errorResponse, ApiError } from '@/lib/rbac';
import { hashPassword } from '@/lib/password';
import { writeAuditStrict } from '@/lib/audit';
import { requireSameOrigin, requireCsrf } from '@/lib/csrf';
import { checkRateLimit, adminLimiter, getClientIp } from '@/lib/ratelimit';
import crypto from 'crypto';
import { ALL_PERMISSIONS } from '@/lib/permissions';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    requireSameOrigin(req);
    requireCsrf(req);
    const superadmin = await requireSuperAdmin(req);
    const ip = getClientIp(req);
    const allowed = await checkRateLimit(adminLimiter, [ip, `superadmin:${superadmin.sub}`]);
    if (!allowed) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }

    const body = await req.json();
    const { name, email, phone, country, password, permissions } = body;

    if (!name || typeof name !== 'string' || !email || typeof email !== 'string') {
      throw new ApiError(400, 'Name and email are required');
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      throw new ApiError(400, 'Valid email is required');
    }
    if (permissions !== undefined && !Array.isArray(permissions)) {
      throw new ApiError(400, 'permissions must be an array');
    }
    const validPermissions = (permissions ?? []).filter(
      (perm: unknown) => typeof perm === 'string' && (ALL_PERMISSIONS as string[]).includes(perm)
    );
    if (Array.isArray(permissions) && validPermissions.length !== permissions.length) {
      throw new ApiError(400, 'Unknown permission');
    }
    if (password !== undefined && (typeof password !== 'string' || password.length < 12 || password.length > 200 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password))) {
      throw new ApiError(400, 'Password must be 12-200 characters with uppercase, lowercase and a number');
    }

    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) {
      throw new ApiError(409, 'An account with this email already exists');
    }

    const defaultPassword = password || crypto.randomBytes(16).toString('hex');
    const passwordHash = await hashPassword(defaultPassword);

    const newAdmin = await prisma.user.create({
      data: {
        name,
        email: normalizedEmail,
        phone: phone || null,
        country: country || 'Nigeria',
        role: 'admin',
        permissions: validPermissions,
        grantedBy: superadmin.sub,
        grantedAt: new Date(),
        passwordHash,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        country: true,
        role: true,
        createdAt: true,
        permissions: true,
        grantedBy: true,
        grantedAt: true,
      },
    });

    await writeAuditStrict({
      actorId: superadmin.sub,
      action: 'admin.create',
      targetId: newAdmin.id,
      metadata: { email: normalizedEmail, role: 'admin', permissions: newAdmin.permissions },
    });

    return NextResponse.json(newAdmin, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
