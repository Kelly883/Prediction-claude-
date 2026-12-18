import { describe, it, expect, vi, afterEach } from 'vitest';
import { reportOperationalFailure, withCronMonitoring } from '@/lib/monitoring';
import { LEAGUES } from '@/lib/seo/leagues';

describe('monitoring', () => {
  afterEach(() => { delete process.env.ALERT_WEBHOOK_URL; vi.restoreAllMocks(); });
  it('alerting is a no-op without webhook and never throws', async () => {
    await expect(reportOperationalFailure('test.event', {})).resolves.toBeUndefined();
  });
  it('cron wrapper rethrows failures after reporting', async () => {
    await expect(withCronMonitoring('test', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(withCronMonitoring('test', async () => 42)).resolves.toBe(42);
  });
});

describe('league SEO data', () => {
  it('five leagues with unique slugs and substantive intros', () => {
    expect(LEAGUES).toHaveLength(5);
    expect(new Set(LEAGUES.map((l) => l.slug)).size).toBe(5);
    for (const l of LEAGUES) {
      expect(l.intro.split(/\s+/).length).toBeGreaterThan(25);
      expect(l.description).toContain(l.name);
    }
  });
});
