import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requirePermission, errorResponse, ApiError } from '@/lib/rbac';
import { assertPublishable } from '@/lib/predictions/integrity';
import { writeAudit } from '@/lib/audit';
import { requireSameOrigin, requireCsrf } from '@/lib/csrf';
import { PERMISSIONS } from '@/lib/permissions';

export const runtime = 'nodejs';

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireSameOrigin(req);
    requireCsrf(req);
    const admin = await requirePermission(req, PERMISSIONS.pages.predictions);
    const { id } = await params;
    const existing = await prisma.predictionPost.findUnique({ where: { id } });
    if (!existing) throw new ApiError(404, 'Not found');
    try {
      assertPublishable(existing);
    } catch (e) {
      throw new ApiError(409, e instanceof Error ? e.message : 'Prediction cannot be published');
    }
    const post = await prisma.predictionPost.update({ where: { id }, data: { status: 'published' } });
    await writeAudit({ actorId: admin.sub, action: 'prediction.publish', targetId: post.id });
    return NextResponse.json(post);
  } catch (err) {
    return errorResponse(err);
  }
}
