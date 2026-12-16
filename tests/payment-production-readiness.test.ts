import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/redis', () => ({ redis: { get: vi.fn(async () => null), set: vi.fn(async () => {}) } }));

import { roundToMinorUnits, resolvePrice, toMinorUnits } from '@/lib/payments';
import { assertPlausibleRate } from '@/lib/fx';

describe('money rounding', () => {
  it('rounds half-up to exact minor units', () => {
    expect(roundToMinorUnits(2.675)).toBe(2.68);
    expect(roundToMinorUnits(10.004)).toBe(10);
    expect(roundToMinorUnits(10.005)).toBe(10.01);
    expect(toMinorUnits(roundToMinorUnits(2.675), 'USD')).toBe(268);
  });

  it('resolvePrice returns 2dp amounts on NGN and USD-override paths', async () => {
    const ng = await resolvePrice({ priceNGN: '5000.005', priceUSDOverride: null, fxMarkupPercent: null }, 'NG');
    expect(ng).toEqual({ amount: 5000.01, currency: 'NGN' });
    const usd = await resolvePrice({ priceNGN: '5000', priceUSDOverride: '9.999', fxMarkupPercent: null }, 'US');
    expect(usd).toEqual({ amount: 10, currency: 'USD' });
  });

  it('zero USD override falls through to FX instead of charging 0', async () => {
    // FX provider is unreachable in tests; static fallback applies.
    const r = await resolvePrice({ priceNGN: 14500, priceUSDOverride: 0, fxMarkupPercent: 0 }, 'US');
    expect(r.currency).toBe('USD');
    expect(r.amount).toBeGreaterThan(0);
    expect(Number(r.amount.toFixed(2))).toBe(r.amount);
  });
});

describe('FX sanity bounds', () => {
  it('accepts plausible NGN/USD rates', () => {
    expect(() => assertPlausibleRate('NGN', 'USD', 1 / 1450)).not.toThrow();
    expect(() => assertPlausibleRate('USD', 'NGN', 1450)).not.toThrow();
  });
  it('rejects inverted or garbage rates', () => {
    expect(() => assertPlausibleRate('NGN', 'USD', 1450)).toThrow();
    expect(() => assertPlausibleRate('USD', 'NGN', 0.00069)).toThrow();
    expect(() => assertPlausibleRate('NGN', 'USD', NaN)).toThrow();
    expect(() => assertPlausibleRate('NGN', 'USD', -1)).toThrow();
  });
});
