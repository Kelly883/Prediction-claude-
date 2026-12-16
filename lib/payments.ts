import crypto from 'crypto';
import { Prisma, PaymentProvider, Currency } from '@prisma/client';
import { prisma } from './prisma';
import { getFxRate } from './fx';
import { ApiError } from './rbac';
import { paystackInitialize } from './providers/paystack';
import { flutterwaveInitialize } from './providers/flutterwave';
import { extractProviderTransactionId as extractPzProviderTransactionId } from './providers/paystack';
import { extractProviderTransactionId as extractFwProviderTransactionId } from './providers/flutterwave';
import { ProviderInitError } from './providers/init-error';
import { timingSafeStringEqual } from './timing-safe';
import { encryptPaymentToken } from './encryption';
import { writeAudit } from './audit';
import { getEnv, requireAppUrl, requirePaystack, requireFlutterwave } from '@/lib/env';

// Re-export provider transaction ID extractors for use in other modules (e.g., cron route)
export { extractPzProviderTransactionId, extractFwProviderTransactionId };

// Keys that carry reusable payment credentials (or subtrees that contain them)
// must never be persisted in cleartext. `authorization`/`card` are dropped as
// whole subtrees so a nested `authorization_code` / `token` cannot survive under
// an alternative property name.
const SENSITIVE_PAYLOAD_KEYS = new Set([
  'authorization_code',
  'card_token',
  'token',
  'secret',
  'password',
  'cvv',
  'pin',
  'otp',
  'raw',
  'authorization',
  'card',
  'reusableauthorization',
  'reusabletoken',
  'signature',
]);

/**
 * Read-path defence-in-depth: replaces sensitive values with a marker so legacy
 * rows that may still contain cleartext credentials are masked on the way out.
 * This is NOT the primary control — writes are sanitized via
 * `sanitizeRawPayload` so cleartext never lands in the database in the first place.
 */
export function redactPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return payload;
  if (Array.isArray(payload)) return payload.map(redactPayload);

  const clone: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (SENSITIVE_PAYLOAD_KEYS.has(key.toLowerCase())) {
      clone[key] = '[redacted]';
      continue;
    }
    clone[key] = redactPayload(value);
  }
  return clone;
}

/**
 * Write-path control (F-01): recursively DROPS any key that carries a reusable
 * payment credential (or a subtree that contains one) before the payload is
 * persisted to `Transaction.rawPayload`. Ordinary, non-sensitive metadata
 * (event, reference, amount, currency, status, customer email, etc.) is kept.
 */
export function sanitizeRawPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return payload;
  if (Array.isArray(payload)) return payload.map(sanitizeRawPayload);

  const clone: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (SENSITIVE_PAYLOAD_KEYS.has(key.toLowerCase())) continue;
    clone[key] = sanitizeRawPayload(value);
  }
  return clone;
}

// Implements design doc Section 5.2 (Payment + Entitlement Activation) and
// the early-renewal rule from PRD Section 9: newEnd = max(currentEnd, now) + planDuration.

export const AUTO_RENEW_TERMS_VERSION = '2026-12-16';

export async function initializePayment(
  userId: string,
  planId: string,
  provider: 'paystack' | 'flutterwave' = 'paystack',
  options: { idempotencyKey?: string; autoRenewConsent?: boolean } = {},
) {
  // Checkout idempotency: a client-generated key identifies one checkout
  // intent. Replays (double-click, network retry, back button) return the
  // original transaction/checkout instead of creating a second payable
  // checkout. The unique constraint on idempotencyKey is the DB backstop.
  if (options.idempotencyKey) {
    const existing = await prisma.transaction.findUnique({
      where: { idempotencyKey: options.idempotencyKey },
    });
    if (existing) {
      if (existing.userId !== userId || existing.planId !== planId || existing.provider !== provider) {
        throw new ApiError(409, 'Idempotency key already used for a different checkout');
      }
      if (existing.checkoutUrl && existing.status === 'pending') {
        return { transactionId: existing.id, amount: Number(existing.amount), currency: existing.currency, checkoutUrl: existing.checkoutUrl, reused: true };
      }
      if (existing.status === 'success') {
        return { transactionId: existing.id, amount: Number(existing.amount), currency: existing.currency, checkoutUrl: existing.checkoutUrl ?? '', alreadyPaid: true };
      }
      // Pending without a checkout URL (uncertain init): fall through and
      // re-initialize with the SAME reference below by reusing the row.
      return resumeCheckout(existing);
    }
  }
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const plan = await prisma.plan.findUniqueOrThrow({ where: { id: planId } });

  // Do not let customers start checkout for a plan an admin has deactivated.
  if (plan.isActive === false) {
    throw new ApiError(400, 'This plan is not available for purchase');
  }

  const { amount, currency, fxRateUsed } = await resolvePrice(plan, user.country);

  // We generate our own reference and hand it to the provider up front
  // (both Paystack and Flutterwave echo back whatever reference/tx_ref we
  // send in their webhook payload), so there's no need to create a
  // placeholder reference and rewrite it after the fact.
  const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
  const reference = `pp_${idempotencyKey}`;
  const callbackUrl = `${requireAppUrl().replace(/\/$/, '')}/payments/callback?provider=${provider}`;

  // P-02: Persist the internal pending transaction BEFORE contacting the
  // provider. If this insert fails we must not create a provider checkout —
  // otherwise a customer could pay against a reference we have no record of,
  // and the webhook could never activate the subscription.
  const tx = await prisma.transaction.create({
    data: {
      userId,
      planId,
      provider,
      providerReference: reference,
      obligationId: canonicalObligationIdFromReference(reference),
      idempotencyKey,
      amount,
      currency,
      fxRateUsed,
      status: 'pending',
      autoRenewConsent: options.autoRenewConsent === true,
    },
  }).catch(async (err: any) => {
    // Concurrent identical checkout intents race on the unique
    // idempotencyKey: the loser reuses the winner's transaction.
    if (err?.code === 'P2002' && options.idempotencyKey) {
      const winner = await prisma.transaction.findUnique({ where: { idempotencyKey: options.idempotencyKey } });
      if (winner && winner.userId === userId) return winner;
    }
    throw err;
  });
  if ((tx as any).checkoutUrl) {
    return { transactionId: tx.id, amount: Number(tx.amount), currency: tx.currency, checkoutUrl: (tx as any).checkoutUrl, reused: true };
  }

  let checkoutUrl: string;
  try {
    if (provider === 'paystack') {
      const { authorizationUrl } = await paystackInitialize({
        email: user.email,
        amountMinorUnits: toMinorUnits(amount, currency),
        currency,
        reference,
        callbackUrl,
      });
      checkoutUrl = authorizationUrl;
    } else {
      const { paymentLink } = await flutterwaveInitialize({
        txRef: reference,
        amount,
        currency,
        redirectUrl: callbackUrl,
        customerEmail: user.email,
      });
      checkoutUrl = paymentLink;
    }
  } catch (err) {
    // A definitive provider rejection (the provider replied and refused) means
    // this attempt can never be paid, so mark the existing row failed. A
    // network/timeout error is *uncertain* — the checkout may or may not have
    // been created — so the pending record is preserved for investigation and
    // recovery, and is never deleted.
    if (err instanceof ProviderInitError && err.definitive) {
      await prisma.transaction
        .update({
          where: { id: tx.id },
          data: { status: 'failed', completedAt: new Date(), rawPayload: sanitizeRawPayload({ providerInitError: err.message }) as any },
        })
        .catch(() => {});
    }
    throw err;
  }

  try { await prisma.transaction.update({ where: { id: tx.id }, data: { checkoutUrl } }); } catch {}
  return { transactionId: tx.id, amount, currency, checkoutUrl };
}

/** Re-initialize a pending transaction that never got a checkout URL, reusing its original reference so the provider dedupes. */
async function resumeCheckout(tx: any) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: tx.userId } });
  const provider = tx.provider as 'paystack' | 'flutterwave';
  const callbackUrl = `${requireAppUrl().replace(/\/$/, '')}/payments/callback?provider=${provider}`;
  let checkoutUrl: string;
  if (provider === 'paystack') {
    const { authorizationUrl } = await paystackInitialize({
      email: user.email,
      amountMinorUnits: toMinorUnits(Number(tx.amount), tx.currency),
      currency: tx.currency,
      reference: tx.providerReference,
      callbackUrl,
    });
    checkoutUrl = authorizationUrl;
  } else {
    const { paymentLink } = await flutterwaveInitialize({
      txRef: tx.providerReference,
      amount: Number(tx.amount),
      currency: tx.currency,
      redirectUrl: callbackUrl,
      customerEmail: user.email,
    });
    checkoutUrl = paymentLink;
  }
  try { await prisma.transaction.update({ where: { id: tx.id }, data: { checkoutUrl } }); } catch {}
  return { transactionId: tx.id, amount: Number(tx.amount), currency: tx.currency, checkoutUrl, reused: true };
}

export async function resolvePrice(
  plan: { priceNGN: any; priceUSDOverride: any; fxMarkupPercent: any },
  userCountry: string,
): Promise<{ amount: number; currency: 'NGN' | 'USD'; fxRateUsed?: number }> {
  // Country may be stored as an ISO code ("NG") by self-registration or as a
  // full name ("Nigeria") by admin/superadmin creation and legacy rows. Treat
  // both as Nigeria so those accounts are billed in NGN, not converted USD.
  const normalizedCountry = (userCountry ?? '').trim().toUpperCase();
  const isNigeria = normalizedCountry === 'NG' || normalizedCountry === 'NIGERIA';
  if (isNigeria) return { amount: roundToMinorUnits(Number(plan.priceNGN)), currency: 'NGN' };

  if (plan.priceUSDOverride != null && Number(plan.priceUSDOverride) > 0) return { amount: roundToMinorUnits(Number(plan.priceUSDOverride)), currency: 'USD' };

  const rate = await getFxRate('NGN', 'USD');
  const markup = Number(plan.fxMarkupPercent ?? 0) / 100;
  // Round ONCE to minor units (2dp) so the stored Decimal, the provider
  // charge, and verification all agree exactly. Unrounded floats previously
  // disagreed at boundaries (DB 2.68 vs Paystack 267 minor units) and
  // stranded legitimately paid charges in mismatch-pending.
  const amount = roundToMinorUnits(Number(plan.priceNGN) * rate * (1 + markup));
  return { amount, currency: 'USD', fxRateUsed: rate };
}

/** Round a major-unit amount to exact minor units (2dp), half-up. */
export function roundToMinorUnits(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/** Paystack wants amounts in the smallest currency unit (kobo/cents); Flutterwave wants major units. */
export function toMinorUnits(amount: number, _currency: string): number {
  return Math.round(amount * 100);
}

/**
 * `Transaction.providerTransactionId` is a String column, but both providers
 * send numeric IDs. Normalize defensively at every write boundary so a raw
 * numeric ID can never reach Prisma (which rejects it and rolls back the
 * entitlement transaction after the customer has already been charged).
 */
export function normalizeProviderTransactionId(
  id: string | number | null | undefined,
): string | null {
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  if (typeof id === 'string' && id.length > 0) return id;
  return null;
}

export async function handleVerifiedWebhook(params: {
  providerReference: string;
  status: 'success' | 'failed';
  amountPaid: number;
  currencyPaid: string;
  customerEmail?: string | null;
  rawPayload: unknown;
  /** Reusable authorization code / card token, if the provider returned one on this charge. */
  renewalToken?: string | null;
  /**
   * Provider transaction ID when the caller already verified it with the
   * provider API. Preferred over re-extracting from `rawPayload`, whose shape
   * varies by path (webhook body vs nested verification envelope).
   */
  providerTransactionId?: string | number | null;
  /**
   * Admin-only recovery override: apply a verified successful charge even if
   * amount/currency/customer don't match the transaction record, and even if
   * the transaction was previously (incorrectly) marked failed/cancelled.
   * Callers must gate this behind admin permission + 2FA and audit it.
   */
  overrideMismatch?: boolean;
}) {
  const MAX_RAW_PAYLOAD_SIZE = 64 * 1024; // 64KB limit
  const rawPayloadStr = JSON.stringify(params.rawPayload);
  if (Buffer.byteLength(rawPayloadStr, 'utf8') > MAX_RAW_PAYLOAD_SIZE) {
    params.rawPayload = { error: 'Payload exceeded maximum size limit', size: Buffer.byteLength(rawPayloadStr, 'utf8') };
  }

  const tx = await prisma.transaction.findUnique({
    where: { providerReference: params.providerReference },
    include: { user: true },
  });
  if (!tx) throw new ApiError(400, 'Unknown transaction reference');

  // Idempotency: webhooks can and will be retried by the provider. If this
  // reference was already processed successfully, return immediately with
  // no-op. Failed/cancelled are also terminal for ordinary webhook delivery,
  // but an admin recovery override may resurrect them: historically, paid
  // transactions could be marked failed by an inconclusive verification or a
  // verification mismatch, and those customers must remain recoverable.
  const canRecoverTerminal =
    params.overrideMismatch === true && params.status === 'success';
  if (
    tx.status === 'success' ||
    tx.status === 'refunded' ||
    tx.status === 'reversed' ||
    ((tx.status === 'failed' || tx.status === 'cancelled') && !canRecoverTerminal)
  ) {
    return tx;
  }

  const now = new Date();

  // Validate amount, currency, and customer email match expected transaction record
  const amountMatches = Number(tx.amount).toFixed(2) === params.amountPaid.toFixed(2);
  const currencyMatches = tx.currency === params.currencyPaid;
  const userMatches =
    !params.customerEmail || !tx.user?.email || params.customerEmail.toLowerCase().trim() === tx.user.email.toLowerCase().trim();

  if (params.status === 'success' && !userMatches && amountMatches && currencyMatches) {
    // Payer-email mismatch alone (e.g. edited at Flutterwave checkout) does
    // not strand a payment whose reference+amount+currency bind it to this
    // account; record it for review instead.
    await writeAudit({ actorId: tx.userId, action: 'payment.payer_email_mismatch', targetId: tx.id, metadata: {} });
  }
  if (
    params.status === 'success' &&
    !params.overrideMismatch &&
    (!amountMatches || !currencyMatches)
  ) {
    // A verified successful charge that doesn't match our record means money
    // moved but we can't safely auto-activate (wrong amount, currency, or
    // payer email). Do NOT mark the transaction failed: that is terminal,
    // blocks manual/admin verification, and strands a paying customer with
    // no recovery path. Keep it pending, persist the sanitized payload for
    // investigation, and let an admin recover it via the override path (or
    // refund it). Webhook retries simply re-check and land here again.
    await prisma.transaction.updateMany({
      where: {
        id: tx.id,
        status: { in: ['pending', 'processing'] },
      },
      data: {
        rawPayload: sanitizeRawPayload(params.rawPayload) as any,
      },
    });
    throw new ApiError(400, 'Transaction verification mismatch (amount, currency, or customer)');
  }

  const providerTransactionId =
    normalizeProviderTransactionId(params.providerTransactionId) ??
    (tx.provider === 'paystack'
      ? extractPzProviderTransactionId(params.rawPayload)
      : extractFwProviderTransactionId(params.rawPayload));

  return prisma.$transaction(async (db) => {
    // ATOMIC STATE TRANSITION:
    // Only transition if the transaction is still pending or processing
    // (or failed/cancelled under an admin recovery override). This strictly
    // enforces that pending -> success is executed exactly once, even under
    // concurrent webhook deliveries.
    const result = await db.transaction.updateMany({
      where: {
        id: tx.id,
        status: {
          in: canRecoverTerminal
            ? ['pending', 'processing', 'failed', 'cancelled']
            : ['pending', 'processing'],
        },
      },
      data: {
        status: params.status,
        completedAt: now,
        rawPayload: sanitizeRawPayload(params.rawPayload) as any,
        // Record the provider transaction ID on every path (first payment,
        // extension, manual/admin verification) for cross-path idempotency.
        // Only set it when known so we never overwrite a stored ID with null.
        ...(providerTransactionId ? { providerTransactionId } : {}),
      },
    });

    if (result.count === 0) {
      // Another concurrent worker/webhook already transitioned this transaction
      return db.transaction.findUniqueOrThrow({ where: { id: tx.id } });
    }

    const updated = await db.transaction.findUniqueOrThrow({ where: { id: tx.id } });

    if (params.status === 'success') {
      await activateOrRenewSubscription(db, tx.userId, updated.id, tx.provider, params.renewalToken ?? null, providerTransactionId, params.rawPayload);
    }

    return updated;
  });
}

async function activateOrRenewSubscription(
  db: Prisma.TransactionClient,
  userId: string,
  transactionId: string,
  provider: PaymentProvider,
  renewalToken: string | null,
  providerTransactionIdInput: string | number | null,
  rawPayload: unknown,
) {
  const providerTransactionId = normalizeProviderTransactionId(providerTransactionIdInput);
  const tx = await db.transaction.findUnique({ where: { id: transactionId } });
  if (!tx) throw new Error(`activateOrRenewSubscription: transaction ${transactionId} not found`);
  if (!tx.planId) throw new Error(`activateOrRenewSubscription: transaction ${transactionId} has no planId — can't determine which plan to activate`);

  const plan = await db.plan.findUnique({ where: { id: tx.planId } });
  if (!plan) throw new Error(`activateOrRenewSubscription: plan ${tx.planId} not found`);

  // Serialize activation per user so concurrent first payments cannot both
  // create an active subscription (the partial unique index is the backstop).
  if (typeof (db as any).$executeRawUnsafe === 'function') {
    await (db as any).$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `activate:${userId}`).catch(() => {});
  }
  const consent = (tx as any).autoRenewConsent === true;
  const existing = await db.subscription.findFirst({ where: { userId, status: 'active' }, orderBy: { endAt: 'desc' } });
  if (!existing) {
    // No existing subscription — create new one (first payment)
    const now = new Date();
    const durationMs = plan.durationDays * 24 * 60 * 60 * 1000;
    const encryptedRenewalAuthCode = renewalToken && consent ? encryptPaymentToken(renewalToken) : undefined;
    const renewalFields = {
      renewalAttempts: 0,
      lastRenewalError: null,
      renewalStatus: 'idle' as const,
      renewalLockedAt: null,
      renewalReference: null,
      ...(encryptedRenewalAuthCode ? { renewalProvider: provider, renewalAuthCode: encryptedRenewalAuthCode } : {}),
    };
    const sub = await db.subscription.create({
      data: {
        userId,
        planId: tx.planId,
        status: 'active',
        autoRenew: consent,
        autoRenewConsentAt: consent ? now : null,
        autoRenewTermsVersion: consent ? AUTO_RENEW_TERMS_VERSION : null,
        startAt: now,
        endAt: new Date(now.getTime() + durationMs),
        ...renewalFields,
      },
    });
    // Set the billing obligation identity for the initial period. The period
    // starts at startAt; the obligation ID is immutable during the period's
    // lifetime and is the single source of truth for all processing paths.
    await db.subscription.update({
      where: { id: sub.id },
      data: {
        billingObligationId: canonicalObligationId(sub.id, sub.startAt.getTime()),
      },
    });
    await db.transaction.update({
      where: { id: transactionId },
      data: {
        subscriptionId: sub.id,
        ...(providerTransactionId ? { providerTransactionId } : {}),
      },
    });
    if (renewalToken) {
      await writeAudit({
        actorId: userId,
        action: 'payment.authorization_updated',
        targetId: transactionId,
        metadata: { provider },
      });
    }
    return;
  }

  // Existing subscription — use shared entitlement application
  const now = new Date();

  // Resolve the canonical billing obligation identity from the subscription's
  // stored billingObligationId. This is immutable during a period's lifetime
  // and does not depend on the mutable endAt, so webhook and cron always
  // converge on the same identity for the same billing period.
  let obligationId = existing.billingObligationId;
  if (!obligationId) {
    // Legacy subscription without a stored obligation ID: derive from the
    // current endAt (start of the new period) and persist it for future use.
    obligationId = canonicalObligationId(existing.id, existing.endAt.getTime());
    await db.subscription.update({
      where: { id: existing.id },
      data: { billingObligationId: obligationId },
    });
  }

  // Align the transaction's obligationId with the canonical obligation
  // identity. The transaction was created during initializePayment with a
  // provider-reference-derived obligationId; we correct it here so webhook
  // and cron converge on the same obligation identity for the same obligation.
  const obligationOwner = await db.transaction.findUnique({ where: { obligationId }, select: { id: true, resultingEndAt: true } });
  if (obligationOwner && obligationOwner.id !== transactionId) {
    // Another transaction (cron renewal or a second manual payment) already
    // owns this billing obligation. Aligning would throw P2002 and strand
    // this paid transaction in pending forever. If entitlement was already
    // applied for the obligation, this payment is a duplicate for the same
    // period: keep it success (already transitioned), flag for refund
    // review, and do not extend again.
    if (obligationOwner.resultingEndAt) {
      await writeAudit({
        actorId: userId,
        action: 'payment.duplicate_obligation_paid',
        targetId: transactionId,
        metadata: { obligationId, otherTransactionId: obligationOwner.id },
      });
      return;
    }
    throw new ApiError(409, 'Billing obligation already claimed by another transaction; reconciliation required');
  }
  await db.transaction.update({
    where: { id: transactionId },
    data: { obligationId },
  });

  const _result = await applyEntitlementIfNotApplied(db, {
    userId,
    subscriptionId: existing.id,
    plan: { id: plan.id, durationDays: plan.durationDays },
    provider,
    providerReference: tx.providerReference,
    obligationId,
    providerTransactionId,
    amount: Number(tx.amount),
    currency: tx.currency,
    fxRateUsed: Number(tx.fxRateUsed ?? 0),
    renewalToken,
    rawPayload,
    now,
  });

  // Update renewal fields if renewalToken provided and consented
  if (renewalToken && consent) {
    const encryptedRenewalAuthCode = encryptPaymentToken(renewalToken);
    await db.subscription.update({
      where: { id: existing.id },
      data: {
        autoRenew: true,
        autoRenewConsentAt: now,
        autoRenewTermsVersion: AUTO_RENEW_TERMS_VERSION,
        renewalProvider: provider,
        renewalAuthCode: encryptedRenewalAuthCode,
        renewalAttempts: 0,
        lastRenewalError: null,
        renewalStatus: 'idle',
        renewalLockedAt: null,
        renewalReference: null,
      },
    });
    // Log security audit event for payment authorization update (never logging token in metadata)
    await writeAudit({
      actorId: userId,
      action: 'payment.authorization_updated',
      targetId: transactionId,
      metadata: { provider },
    });
  }
}

/**
 * Shared entitlement application with cross-path idempotency.
 *
 * Enforces at-most-one entitlement application per canonical billing
 * obligation using database-level uniqueness on `Transaction.obligationId`
 * and `(provider, providerTransactionId)`. Application-level `findUnique`
 * checks are fast-path optimizations only; the database constraints are the
 * authoritative concurrency guard.
 *
 * The `obligationId` parameter is the canonical billing obligation identity,
 * derived from `subscriptionId + periodEpoch` (the business obligation), NOT
 * from any provider reference. Both webhook and cron compute the same
 * `obligation_${subscriptionId}_${periodEpoch}` for the same obligation,
 * so they converge on one entitlement application.
 *
 * Returns { applied: true, subscription } if entitlement was newly applied,
 * or { applied: false, subscription } if already applied (idempotent).
 */
async function applyEntitlementIfNotApplied(
  db: Prisma.TransactionClient,
  params: {
    userId: string;
    subscriptionId: string;
    plan: { id: string; durationDays: number };
    provider: PaymentProvider;
    providerReference: string;
    obligationId: string;
    providerTransactionId: string | number | null;
    amount: number;
    currency: Currency;
    fxRateUsed: number | null;
    renewalToken: string | null;
    rawPayload: unknown;
    now: Date;
  },
): Promise<{ applied: boolean; subscription: { id: string; endAt: Date } }> {
  const obligationId = params.obligationId;
  const providerTransactionId = normalizeProviderTransactionId(params.providerTransactionId);

  // 1. Fast-path: check if entitlement already applied for this obligation.
  //    `resultingEndAt` is set only after a successful entitlement application.
  const existingByObligation = await db.transaction.findUnique({
    where: { obligationId },
    select: { id: true, resultingEndAt: true },
  });
  if (existingByObligation?.resultingEndAt) {
    const sub = await db.subscription.findUnique({
      where: { id: params.subscriptionId },
      select: { id: true, endAt: true },
    });
    return { applied: false, subscription: sub! };
  }

  // 2. Fast-path: check provider-transaction deduplication (cross-path).
  if (providerTransactionId) {
    const existingByProviderTx = await db.transaction.findUnique({
      where: {
        provider_providerTransactionId: {
          provider: params.provider,
          providerTransactionId,
        },
      },
      select: { id: true, resultingEndAt: true },
    });
    if (existingByProviderTx?.resultingEndAt) {
      const sub = await db.subscription.findUnique({
        where: { id: params.subscriptionId },
        select: { id: true, endAt: true },
      });
      return { applied: false, subscription: sub! };
    }
  }

  // 3. Find or create the entitlement transaction record.
  let txRecord = existingByObligation;
  if (!txRecord) {
    try {
      txRecord = await db.transaction.create({
        data: {
          userId: params.userId,
          subscriptionId: params.subscriptionId,
          planId: params.plan.id,
          provider: params.provider,
          providerReference: params.providerReference,
          obligationId,
          providerTransactionId,
          idempotencyKey: crypto.randomUUID(),
          amount: params.amount,
          currency: params.currency,
          fxRateUsed: params.fxRateUsed,
          status: 'success',
          completedAt: params.now,
          rawPayload: sanitizeRawPayload(params.rawPayload) as any,
        },
      });
    } catch (err) {
      const prismaErr = err as { code?: string };
      if (prismaErr.code === 'P2002') {
        // Database unique constraint enforced concurrency — another
        // transaction already claimed this obligation. Re-read and recognize
        // the existing result idempotently.
        const reRead = await db.transaction.findUnique({
          where: { obligationId },
          select: { id: true, resultingEndAt: true },
        });
        if (reRead?.resultingEndAt) {
          const sub = await db.subscription.findUnique({
            where: { id: params.subscriptionId },
            select: { id: true, endAt: true },
          });
          return { applied: false, subscription: sub! };
        }
        if (reRead) {
          txRecord = reRead;
        } else {
          // Obligation not found despite P2002 — unexpected; re-throw.
          throw err;
        }
      } else {
        throw err;
      }
    }
  } else {
    // Existing record from initializePayment — update it to mark entitlement.
    txRecord = await db.transaction.update({
      where: { id: txRecord.id },
      data: {
        status: 'success',
        completedAt: params.now,
        subscriptionId: params.subscriptionId,
        // Never overwrite a stored provider transaction ID with null.
        ...(providerTransactionId ? { providerTransactionId } : {}),
        rawPayload: sanitizeRawPayload(params.rawPayload) as any,
      },
    });
  }

  // 4. Capture previous expiry for audit before atomic update.
  const currentSub = await db.subscription.findUnique({
    where: { id: params.subscriptionId },
    select: { endAt: true },
  });
  const previousEndAt = currentSub?.endAt ?? null;

  // 5. Atomic subscription expiry update:
  //    newEndAt = GREATEST(currentEndAt, now) + durationDays
  //    Single SQL statement — no read-then-write race window. An expired
  //    subscription extends from now; an active one extends from its current
  //    expiry. Concurrent extensions are serialized by the row lock.
  //    Renewal fields are reset on successful entitlement application.
  const rowsAffected = await db.$executeRawUnsafe(
    `UPDATE "Subscription"
       SET "planId" = $4,
           "endAt" = GREATEST("endAt", $1::timestamptz) + ($2 * interval '1 day'),
           "updatedAt" = $1::timestamptz,
           "renewalStatus" = 'idle',
           "renewalLockedAt" = NULL,
           "renewalReference" = NULL,
           "renewalAttempts" = 0,
           "lastRenewalError" = NULL,
           "renewalReminderSentAt" = NULL
     WHERE "id" = $3 AND "status" = 'active'`,
    params.now,
    params.plan.durationDays,
    params.subscriptionId,
    params.plan.id,
  );
  if (typeof rowsAffected === 'number' && rowsAffected === 0) {
    // Subscription was not active (cancelled/expired between read and
    // update): entitlement was NOT granted. Fail the whole transaction so
    // the payment stays recoverable instead of recording a phantom grant.
    throw new ApiError(409, 'Subscription is not active; entitlement not applied');
  }

  // 6. Read resulting expiry and persist to audit fields.
  const updatedSub = await db.subscription.findUnique({
    where: { id: params.subscriptionId },
    select: { id: true, endAt: true },
  });
  const resultingEndAt = updatedSub?.endAt ?? null;

  // 7. Persist audit fields on the transaction record.
  await db.transaction.update({
    where: { id: txRecord.id },
    data: {
      previousEndAt,
      resultingEndAt,
    },
  });

  // 8. Update the subscription's billingObligationId to point to the NEXT
  //    billing period. The obligation just applied (identified by obligationId)
  //    is now complete; the next period starts at the resulting endAt.
  //    This stored identity is immutable during a period's lifetime and is the
  //    single source of truth that webhook, cron, and reconciliation all read,
  //    preventing divergent obligation IDs when endAt changes between reads.
  await db.subscription.update({
    where: { id: params.subscriptionId },
    data: {
      billingObligationId: canonicalObligationId(params.subscriptionId, resultingEndAt!.getTime()),
    },
  });

  return { applied: true, subscription: updatedSub! };
}

export { applyEntitlementIfNotApplied };

/**
 * Derives the canonical billing obligation ID from a subscription and period.
 *
 * Format: obligation_<subscriptionId>_<periodEpoch>
 *
 * This is shared by webhook, cron, and reconciliation so all paths resolve
 * to the same identity for the same billing obligation:
 *   obligation_sub-1_1234567890
 *
 * Use this instead of deriving obligation identity from provider references
 * (`pp_<uuid>` vs `renew_<sub.id>_<periodEpoch>_attN`), which are path-specific
 * and do not converge.
 */
export function canonicalObligationId(
  subscriptionId: string,
  periodEpoch: number,
): string {
  return `obligation_${subscriptionId}_${periodEpoch}`;
}

/**
 * Legacy helper: strips attempt suffixes (`_attN`) from provider references.
 *
 * Kept for backward compatibility with `initializePayment`, which sets the
 * initial `obligationId` on a pending transaction before any subscription or
 * period is known. This legacy value is corrected to the canonical form
 * (`obligation_<subscriptionId>_<periodEpoch>`) by callers of
 * `applyEntitlementIfNotApplied` once the subscription and period are known.
 *
 * Do NOT use this for entitlement deduplication — it does not converge across
 * webhook and cron paths.
 */
export function canonicalObligationIdFromReference(
  providerReference: string,
): string {
  return providerReference.replace(/_att\d+$/, '');
}

export async function cancelAutoRenew(userId: string) {
  const sub = await prisma.subscription.findFirst({ where: { userId, status: 'active' }, orderBy: { endAt: 'desc' } });
  if (!sub) throw new ApiError(400, 'No active subscription');
  // Access persists until endAt — only future renewals stop. Cancel every
  // active subscription (defence against legacy duplicates) and erase the
  // stored reusable token so it cannot be charged or leaked later.
  await prisma.subscription.updateMany({
    where: { userId, status: 'active' },
    data: { autoRenew: false, renewalAuthCode: null, renewalProvider: null },
  });
  return prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
}

export function verifyPaystackSignature(rawBody: string, signature: string | null): boolean {
  if (!signature) return false;
  try {
    requirePaystack();
  } catch {
    return false;
  }
  const expected = crypto.createHmac('sha512', getEnv().PAYSTACK_SECRET_KEY!).update(rawBody).digest('hex');
  return timingSafeStringEqual(expected, signature);
}

export function verifyFlutterwaveSignature(hash: string | null): boolean {
  if (!hash) return false;
  try {
    requireFlutterwave();
  } catch {
    return false;
  }
  return timingSafeStringEqual(hash, getEnv().FLUTTERWAVE_WEBHOOK_SECRET_HASH!);
}
