import { describe, it, expect } from 'vitest';
import { GUIDES, MARKET_PAGES } from '@/lib/seo/content';
import { breadcrumbJsonLd } from '@/lib/seo/structured-data';
import robots from '@/app/robots';

describe('SEO content architecture', () => {
  it('guides and market pages have unique slugs, titles and substantive content', () => {
    const slugs = [...GUIDES.map((g) => g.slug), ...MARKET_PAGES.map((m) => m.slug)];
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const g of GUIDES) {
      expect(g.title.length).toBeGreaterThan(20);
      expect(g.description.length).toBeGreaterThan(50);
      const words = (g.intro + ' ' + g.sections.flatMap((s) => s.paragraphs).join(' ')).split(/\s+/).length;
      expect(words).toBeGreaterThan(170);
    }
    for (const m of MARKET_PAGES) {
      expect(GUIDES.some((g) => g.slug === m.guideSlug)).toBe(true);
    }
  });

  it('no misleading guaranteed-win claims in SEO content', () => {
    const text = JSON.stringify({ GUIDES, MARKET_PAGES }).toLowerCase();
    for (const claim of ['guaranteed win', 'guaranteed profit', 'risk-free', '100% accurate', 'sure win']) {
      expect(text).not.toContain(claim);
    }
  });

  it('breadcrumb JSON-LD uses absolute URLs', () => {
    const b: any = breadcrumbJsonLd([{ name: 'Home', href: '/' }, { name: 'Guides', href: '/guides' }]);
    for (const item of b.itemListElement) expect(item.item).toMatch(/^https?:\/\//);
  });

  it('robots blocks private areas and points at the sitemap', () => {
    const r: any = robots();
    const disallow = r.rules[0].disallow.join(' ');
    for (const path of ['/admin/', '/dashboard/', '/api/', '/login', '/superadmin/']) {
      expect(disallow).toContain(path);
    }
    expect(r.sitemap).toMatch(/\/sitemap\.xml$/);
  });
});
