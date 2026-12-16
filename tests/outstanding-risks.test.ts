import { describe, it, expect, vi, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { serializeTransaction, serializeSubscription } from '@/lib/serializers';
import { parsePagination } from '@/lib/pagination';
import { validateProductionEnv, resetEnvCache } from '@/lib/env';

describe('serialization allowlists', () => {
  it('transaction serializer drops internal fields', () => {
    const out = serializeTransaction({
      id: '1', planId: 'p', subscriptionId: 's', provider: 'paystack',
      providerReference: 'ref', amount: 100, currency: 'NGN', status: 'success',
      createdAt: new Date(), completedAt: null,
      idempotencyKey: 'secret', obligationId: 'o', providerTransactionId: '9',
      fxRateUsed: 1, rawPayload: { a: 1 }, userId: 'u',
    });
    expect(Object.keys(out)).not.toContain('idempotencyKey');
    expect(Object.keys(out)).not.toContain('rawPayload');
    expect(Object.keys(out)).not.toContain('providerTransactionId');
    expect(out.providerReference).toBe('ref');
  });

  it('subscription serializer drops renewal/billing internals and plan fx markup', () => {
    const out = serializeSubscription({
      id: '1', planId: 'p', status: 'active', autoRenew: true,
      startAt: new Date(), endAt: new Date(), renewalProvider: 'paystack',
      createdAt: new Date(), renewalAuthCode: 'secret', renewalReference: 'r',
      billingObligationId: 'b', lastRenewalError: 'e', renewalAttempts: 3,
      plan: { id: 'p', name: 'Pro', durationDays: 30, priceNGN: 100, fxMarkupPercent: 5 },
    });
    expect(JSON.stringify(out)).not.toContain('secret');
    expect(JSON.stringify(out)).not.toContain('fxMarkupPercent');
    expect(out.plan.name).toBe('Pro');
  });
});

describe('pagination caps', () => {
  it('caps page and pageSize', () => {
    const req = new NextRequest('http://localhost/api/x?page=999999&pageSize=9999');
    const { page, pageSize } = parsePagination(req);
    expect(page).toBeLessThanOrEqual(1000);
    expect(pageSize).toBeLessThanOrEqual(100);
  });
});

describe('production env validation', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    resetEnvCache();
  });

  it('is a no-op outside production', () => {
    (process.env as any).NODE_ENV = 'test';
    expect(() => validateProductionEnv()).not.toThrow();
  });

  it('fails fast in production when required config is missing', () => {
    (process.env as any).NODE_ENV = 'production';
    process.env.DATABASE_URL = 'postgresql://u:p@localhost:5432/db';
    process.env.JWT_ACCESS_SECRET = 'a'.repeat(40);
    process.env.JWT_REFRESH_SECRET = 'b'.repeat(40);
    process.env.CRON_SECRET = 'c'.repeat(40);
    delete process.env.DIRECT_URL;
    delete process.env.APP_URL;
    delete process.env.S3_BUCKET;
    resetEnvCache();
    expect(() => validateProductionEnv()).toThrow(/DIRECT_URL/);
  });
});
