import { describe, it, expect } from 'vitest';
import { assertPredictionUpdateAllowed, assertPublishable } from '@/lib/predictions/integrity';

describe('prediction integrity', () => {
  it('settled predictions are immutable', () => {
    expect(() => assertPredictionUpdateAllowed({ status: 'archived', outcome: 'won' }, { outcome: 'lost' })).toThrow(/immutable/);
    expect(() => assertPredictionUpdateAllowed({ status: 'published', outcome: 'lost' }, { title: 'x' })).toThrow(/immutable/);
  });
  it('published content is frozen but settlement is allowed once', () => {
    expect(() => assertPredictionUpdateAllowed({ status: 'published', outcome: 'pending' }, { items: [] })).toThrow(/frozen/);
    expect(() => assertPredictionUpdateAllowed({ status: 'published', outcome: 'pending' }, { bookingCode: 'X' })).toThrow(/frozen/);
    expect(() => assertPredictionUpdateAllowed({ status: 'published', outcome: 'pending' }, { outcome: 'won' })).not.toThrow();
  });
  it('drafts cannot be settled and cannot be re-published after archive', () => {
    expect(() => assertPredictionUpdateAllowed({ status: 'draft', outcome: 'pending' }, { outcome: 'won' })).toThrow(/Only published/);
    expect(() => assertPublishable({ status: 'archived', outcome: 'won' })).toThrow(/re-published/);
    expect(() => assertPublishable({ status: 'draft', outcome: 'pending' })).not.toThrow();
    expect(() => assertPublishable(null)).toThrow(/Not found/);
  });
});

import { archiveStats } from '@/lib/predictions/integrity';

describe('void outcome', () => {
  it('pending can settle to void; void is then immutable', () => {
    expect(() => assertPredictionUpdateAllowed({ status: 'published', outcome: 'pending' }, { outcome: 'void' })).not.toThrow();
    expect(() => assertPredictionUpdateAllowed({ status: 'archived', outcome: 'void' }, { outcome: 'won' })).toThrow(/immutable/);
    expect(() => assertPublishable({ status: 'archived', outcome: 'void' })).toThrow(/re-published/);
  });
  it('void does not affect win rate denominator', () => {
    expect(archiveStats(7, 3, 5)).toEqual({ total: 15, won: 7, lost: 3, void: 5, winRate: 70 });
    expect(archiveStats(0, 0, 4).winRate).toBe(0);
  });
});
