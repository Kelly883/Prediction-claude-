import { PredictionPost } from '@prisma/client';
import { prisma } from './prisma';

/**
 * Core paywall rule (PRD Section 5 / design doc Section 4), in priority order:
 *   admin bypass -> complimentary access -> active free rule/window ->
 *   post.freeUntil -> active subscription covering the post's category.
 * This is the ONLY place that decides visibility — every route that returns
 * prediction content must call this server-side and never trust a client flag.
 */
export async function canView(userId: string | null, post: PredictionPost): Promise<boolean> {
  if (!userId) return false;

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.deletedAt) return false;
  if (user.role === 'admin' || user.role === 'superadmin') return true;

  // Unpublished content (draft/scheduled) is never visible to ordinary
  // users, even entitled subscribers who learn the post/media UUID.
  // Archived posts remain viewable under the normal entitlement rules.
  if (post.status !== 'published' && post.status !== 'archived') return false;

  const now = new Date();

  const comp = await prisma.complimentaryAccess.findFirst({
    where: {
      userId,
      OR: [{ postId: post.id }, { postId: null }],
      AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
    },
  });
  if (comp) return true;

  const activeRules = await prisma.freeAccessRule.findMany({ where: { isActive: true } });
  for (const rule of activeRules) {
    if (rule.type === 'promo_window' && rule.startAt && rule.endAt && rule.startAt <= now && rule.endAt >= now) {
      return true;
    }
    // Global trial: N days from the user's own signup date, not a shared
    // calendar window — a rule created today still gives a user who signed
    // up last week zero remaining trial days, which is the correct behavior
    // (it's "N days after you join", not "N days from when this rule exists").
    if (rule.type === 'global_trial' && rule.trialDays) {
      const trialEnd = new Date(user.createdAt.getTime() + rule.trialDays * 24 * 60 * 60 * 1000);
      if (now < trialEnd) return true;
    }
  }

  if (post.freeUntil && now < post.freeUntil) return true;

  // Renewal grace period: a customer whose auto-renewal charge is being
  // retried/reconciled keeps access for up to 3 days past endAt, so a
  // transient card/provider failure does not instantly cut off a paying
  // subscriber. Grace ends when the retry budget is exhausted (the cron
  // then expires the subscription) or the customer cancels auto-renew.
  const graceCutoff = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
  const inGrace = (sub: any) =>
    sub &&
    (sub.endAt > now ||
      (sub.autoRenew &&
        sub.endAt > graceCutoff &&
        ['failed', 'processing', 'reconciliation_required'].includes(sub.renewalStatus)));

  if ((post.visibility === 'subscribers' || post.visibility === 'plan_specific') && post.planIds && post.planIds.length > 0) {
    const activeSub = await prisma.subscription.findFirst({
      where: { userId, status: 'active', endAt: { gt: graceCutoff }, planId: { in: post.planIds } },
      orderBy: { endAt: 'desc' },
    });
    if (inGrace(activeSub)) return true;
    return false;
  }

  const activeSub = await prisma.subscription.findFirst({
    where: { userId, status: 'active', endAt: { gt: graceCutoff } },
    include: { plan: true },
    orderBy: { endAt: 'desc' },
  });
  if (!inGrace(activeSub)) return false;

  if (activeSub?.plan) {
    if (activeSub.plan.accessScope === 'all') return true;
    const overlaps = post.categoryIds.some((c) => activeSub.plan!.categoryIds.includes(c));
    if (overlaps) return true;
  }

  return false;
}

/** Strips content that must not leak to a non-entitled viewer. */
export function toTeaser(post: PredictionPost, matchCount: number) {
  return {
    id: post.id,
    title: post.title,
    scheduledAt: post.scheduledAt,
    categoryIds: post.categoryIds,
    status: post.status,
    matchCount,
    locked: true,
  };
}
