import { prisma } from './prisma';
import { writeAudit } from './audit';

export type ReversalKind = 'refunded' | 'reversed' | 'disputed';

/**
 * A refunded/reversed/charged-back payment must never keep reading as an
 * ordinary success with entitlement running. Mark the transaction, end the
 * entitlement it granted (access stops now for refund/reversal; dispute
 * freezes auto-renew pending outcome), erase the reusable token, and audit.
 */
export async function handleProviderReversal(params: {
  providerReference: string;
  kind: ReversalKind;
  provider: string;
  rawPayload: unknown;
}): Promise<{ found: boolean }> {
  const tx = await prisma.transaction.findUnique({
    where: { providerReference: params.providerReference },
  });
  if (!tx) {
    await writeAudit({
      action: 'payment.reversal_unknown_reference',
      metadata: { provider: params.provider, kind: params.kind, reference: params.providerReference },
    });
    return { found: false };
  }
  if (tx.status === params.kind) return { found: true };

  await prisma.$transaction(async (db) => {
    await db.transaction.update({
      where: { id: tx.id },
      data: { status: params.kind as any, completedAt: new Date() },
    });
    if (tx.subscriptionId) {
      const sub = await db.subscription.findUnique({ where: { id: tx.subscriptionId } });
      if (sub && sub.status === 'active') {
        const revokeAccess = params.kind !== 'disputed';
        await db.subscription.update({
          where: { id: sub.id },
          data: {
            autoRenew: false,
            renewalAuthCode: null,
            renewalProvider: null,
            ...(revokeAccess
              ? { status: 'expired' as const, endAt: new Date(Math.min(sub.endAt.getTime(), Date.now())) }
              : {}),
          },
        });
      }
    }
  });

  await writeAudit({
    actorId: tx.userId,
    action: `payment.${params.kind}`,
    targetId: tx.id,
    metadata: { provider: params.provider, reference: params.providerReference },
  });
  return { found: true };
}
