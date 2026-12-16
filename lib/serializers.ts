/**
 * Explicit allowlist serializers for user-facing responses. Spread-and-strip
 * (`{...record, rawPayload: redacted}`) leaks every future/internal column
 * by default; these pick only fields the client needs.
 */
export function serializeTransaction(tx: any) {
  return {
    id: tx.id,
    planId: tx.planId,
    subscriptionId: tx.subscriptionId,
    provider: tx.provider,
    providerReference: tx.providerReference,
    amount: tx.amount,
    currency: tx.currency,
    status: tx.status,
    createdAt: tx.createdAt,
    completedAt: tx.completedAt,
  };
}

export function serializePlan(plan: any) {
  if (!plan) return plan;
  return {
    id: plan.id,
    name: plan.name,
    durationDays: plan.durationDays,
    priceNGN: plan.priceNGN,
    priceUSDOverride: plan.priceUSDOverride,
    accessScope: plan.accessScope,
    categoryIds: plan.categoryIds,
    isActive: plan.isActive,
    currency: plan.currency,
  };
}

export function serializeSubscription(sub: any) {
  return {
    id: sub.id,
    planId: sub.planId,
    status: sub.status,
    autoRenew: sub.autoRenew,
    startAt: sub.startAt,
    endAt: sub.endAt,
    renewalProvider: sub.renewalProvider,
    createdAt: sub.createdAt,
    plan: serializePlan(sub.plan),
  };
}
