import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requirePermissionWith2FA, errorResponse } from '@/lib/rbac';
import { PERMISSIONS } from '@/lib/permissions';
import { requireSameOrigin, requireCsrf } from '@/lib/csrf';
import { writeAuditStrict } from '@/lib/audit';
import { formatCsvValue } from '@/lib/csv-safe';
import { checkRateLimit, adminLimiter, getClientIp } from '@/lib/ratelimit';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    requireSameOrigin(req);
    requireCsrf(req);
    const admin = await requirePermissionWith2FA(req, PERMISSIONS.pages.users);
    // Unbounded PII export: rate-limit per admin/IP.
    if (!(await checkRateLimit(adminLimiter, [getClientIp(req), `admin:${admin.sub}`]))) {
      return NextResponse.json({ error: 'Too many requests, try again shortly' }, { status: 429 });
    }
    const users = await prisma.user.findMany({
      where: { role: 'user', deletedAt: null },
      select: { id: true, name: true, email: true, phone: true, country: true, createdAt: true },
      take: 10000,
    });

    // PRD Section 11: user exports must be audited.
    await writeAuditStrict({ actorId: admin.sub, action: 'user.export', metadata: { count: users.length } });

    const header = 'id,name,email,phone,country,createdAt';
    const rows = users.map((u: any) => `${u.id},${formatCsvValue(u.name)},${formatCsvValue(u.email)},${formatCsvValue(u.phone ?? '')},${formatCsvValue(u.country)},${formatCsvValue(u.createdAt instanceof Date ? u.createdAt.toISOString() : new Date(u.createdAt).toISOString())}`);
    return NextResponse.json({ csv: [header, ...rows].join('\n') });
  } catch (err) {
    return errorResponse(err);
  }
}
