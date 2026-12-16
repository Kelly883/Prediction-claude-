import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requirePermission, errorResponse } from '@/lib/rbac';
import { PERMISSIONS } from '@/lib/permissions';
import { parsePagination, withPaginationHeaders } from '@/lib/pagination';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  try {
    await requirePermission(req, PERMISSIONS.pages.transactions);
    const rawStatus = req.nextUrl.searchParams.get('status');
    const STATUSES = ['pending', 'processing', 'success', 'failed', 'cancelled', 'refunded', 'reversed', 'disputed'];
    const status = rawStatus && STATUSES.includes(rawStatus) ? rawStatus : null;
    const rawProvider = req.nextUrl.searchParams.get('provider');
    const provider = rawProvider === 'paystack' || rawProvider === 'flutterwave' ? rawProvider : null;
    const q = (req.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 200);
    const where: any = {
      ...(status ? { status } : {}),
      ...(provider ? { provider } : {}),
      ...(q
        ? {
            OR: [
              { providerReference: { contains: q, mode: 'insensitive' } },
              { user: { email: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const { page, pageSize, offset } = parsePagination(req);

    const [transactions, total] = await Promise.all([
      prisma.transaction.findMany({
        where,
        include: {
          user: {
            select: { id: true, name: true, email: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: offset,
        take: pageSize,
      }),
      prisma.transaction.count({ where }),
    ]);

    // Allowlist: admins need operational fields, not idempotency keys,
    // obligation internals, or raw provider payloads by default.
    const safe = transactions.map((tx: any) => ({
      id: tx.id,
      userId: tx.userId,
      user: tx.user,
      planId: tx.planId,
      subscriptionId: tx.subscriptionId,
      provider: tx.provider,
      providerReference: tx.providerReference,
      providerTransactionId: tx.providerTransactionId,
      amount: tx.amount,
      currency: tx.currency,
      status: tx.status,
      createdAt: tx.createdAt,
      completedAt: tx.completedAt,
      previousEndAt: tx.previousEndAt,
      resultingEndAt: tx.resultingEndAt,
    }));

    const res = NextResponse.json(safe);
    return withPaginationHeaders(res, page, pageSize, total);
  } catch (err) {
    return errorResponse(err);
  }
}
