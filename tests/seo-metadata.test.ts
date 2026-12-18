import { describe, it, expect, afterEach } from 'vitest';
import { buildMetadata, DEFAULT_KEYWORDS } from '@/lib/seo/metadata';

describe('SEO metadata', () => {
  afterEach(() => {
    delete process.env.GOOGLE_SITE_VERIFICATION;
    delete process.env.BING_SITE_VERIFICATION;
  });

  it('uses the generated PNG OG image route (social crawlers do not render SVG)', () => {
    const m = buildMetadata({ title: 'T', description: 'D', pathname: '/' });
    const images = (m.openGraph as any).images;
    expect(images[0].url).toMatch(/\/opengraph-image$/);
    expect(images[0].width).toBe(1200);
    expect(images[0].height).toBe(630);
  });

  it('includes betting/prediction keywords and googleBot preview directives', () => {
    const m = buildMetadata({ title: 'T', description: 'D', pathname: '/' });
    expect(m.keywords).toEqual(DEFAULT_KEYWORDS);
    expect(DEFAULT_KEYWORDS).toContain('football predictions today');
    expect((m.robots as any).googleBot['max-image-preview']).toBe('large');
  });

  it('emits search-engine verification only when env vars are set', () => {
    expect(buildMetadata({ title: 'T', description: 'D' }).verification).toBeUndefined();
    process.env.GOOGLE_SITE_VERIFICATION = 'g-token';
    process.env.BING_SITE_VERIFICATION = 'b-token';
    const m = buildMetadata({ title: 'T', description: 'D' });
    expect(m.verification?.google).toBe('g-token');
    expect((m.verification?.other as any)['msvalidate.01']).toBe('b-token');
  });

  it('noIndex pages stay out of the index', () => {
    const m = buildMetadata({ title: 'T', description: 'D', noIndex: true });
    expect(m.robots).toEqual({ index: false, follow: false });
  });
});
