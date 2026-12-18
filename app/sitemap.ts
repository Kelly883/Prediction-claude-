import { MetadataRoute } from 'next';
import { GUIDES, MARKET_PAGES } from '@/lib/seo/content';
import { getBaseUrl } from '@/lib/seo/metadata';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = getBaseUrl();

  const publicPages = [
    { url: `${baseUrl}/`, priority: 1.0, changeFrequency: 'daily' as const },
    { url: `${baseUrl}/football-predictions`, priority: 0.9, changeFrequency: 'weekly' as const },
    { url: `${baseUrl}/pricing`, priority: 0.9, changeFrequency: 'weekly' as const },
    { url: `${baseUrl}/how-it-works`, priority: 0.8, changeFrequency: 'weekly' as const },
    { url: `${baseUrl}/faq`, priority: 0.8, changeFrequency: 'weekly' as const },
    { url: `${baseUrl}/privacy`, priority: 0.3, changeFrequency: 'monthly' as const },
    { url: `${baseUrl}/terms`, priority: 0.3, changeFrequency: 'monthly' as const },
    { url: `${baseUrl}/archive`, priority: 0.7, changeFrequency: 'daily' as const },
  ];

  publicPages.push(
    { url: `${baseUrl}/predictions/today`, priority: 0.9, changeFrequency: 'daily' as const },
    { url: `${baseUrl}/predictions/tomorrow`, priority: 0.8, changeFrequency: 'daily' as const },
    { url: `${baseUrl}/betting-tips`, priority: 0.8, changeFrequency: 'weekly' as const },
    { url: `${baseUrl}/guides`, priority: 0.8, changeFrequency: 'weekly' as const },
    { url: `${baseUrl}/refund-policy`, priority: 0.3, changeFrequency: 'monthly' as const },
  );
  for (const m of MARKET_PAGES) {
    publicPages.push({ url: `${baseUrl}/betting-tips/${m.slug}`, priority: 0.7, changeFrequency: 'weekly' as const });
  }
  for (const g of GUIDES) {
    publicPages.push({ url: `${baseUrl}/guides/${g.slug}`, priority: 0.6, changeFrequency: 'monthly' as const });
  }

  const leagues = [
    'premier-league',
    'champions-league',
    'la-liga',
    'serie-a',
    'bundesliga',
  ];
  for (const league of leagues) {
    publicPages.push({
      url: `${baseUrl}/leagues/${league}`,
      priority: 0.7,
      changeFrequency: 'weekly' as const,
    });
  }

  return publicPages;
}
