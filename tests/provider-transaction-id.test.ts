import { describe, it, expect } from 'vitest';
import { extractProviderTransactionId as extractPaystackId } from '@/lib/providers/paystack';
import { extractProviderTransactionId as extractFlutterwaveId } from '@/lib/providers/flutterwave';

// Regression coverage: both providers send numeric transaction IDs, but
// Transaction.providerTransactionId is a String column. Returning the number
// made Prisma reject the write and roll back entitlement application after a
// successful charge (renewals and subscription extensions).
describe('extractProviderTransactionId', () => {
  it('stringifies numeric provider IDs', () => {
    expect(extractPaystackId({ data: { id: 123456789 } })).toBe('123456789');
    expect(extractFlutterwaveId({ data: { id: 999 } })).toBe('999');
  });

  it('unwraps nested verification/webhook envelopes', () => {
    expect(extractPaystackId({ verification: { data: { id: 7 } } })).toBe('7');
    expect(extractFlutterwaveId({ webhook: { data: { id: 8 } } })).toBe('8');
    expect(extractFlutterwaveId({ verification: { data: { id: '9' } } })).toBe('9');
  });

  it('returns null for missing/invalid IDs', () => {
    expect(extractPaystackId({ data: {} })).toBeNull();
    expect(extractFlutterwaveId(null)).toBeNull();
    expect(extractPaystackId(undefined)).toBeNull();
  });
});
