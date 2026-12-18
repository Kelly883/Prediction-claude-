import type { Metadata } from 'next';

export const DEFAULT_KEYWORDS = [
  'football predictions',
  'football predictions today',
  'betting tips',
  'sure odds today',
  'booking codes',
  'accumulator tips',
  'Premier League predictions',
  'Champions League predictions',
  'BTTS tips',
  'over 2.5 goals tips',
];

function toAbsoluteUrl(input: string): string {
  if (!input.startsWith('http://') && !input.startsWith('https://')) {
    return `https://${input}`;
  }
  return input;
}

export function buildMetadata(base: {
  title: string;
  description: string;
  pathname?: string;
  image?: string;
  keywords?: string[];
  noIndex?: boolean;
  alternates?: { languages?: Record<string, string>; canonical?: string; types?: Record<string, string> };
}) {
  const rawBase = process.env.APP_URL || 'http://localhost:3000';
  const baseUrl = toAbsoluteUrl(rawBase);
  const pathname = base.pathname || '';
  const url = baseUrl + pathname;
  const imageUrl = base.image || `${baseUrl}/opengraph-image`;

  const alternates: Metadata['alternates'] = {
    canonical: base.alternates?.canonical || url,
  };

  if (base.alternates?.languages) {
    alternates.languages = base.alternates.languages;
  } else {
    alternates.languages = {
      en: url,
      'x-default': url,
    };
  }

  if (base.alternates?.types) {
    alternates.types = base.alternates.types;
  }

  const verification: Metadata['verification'] = {};
  if (process.env.GOOGLE_SITE_VERIFICATION) verification.google = process.env.GOOGLE_SITE_VERIFICATION;
  if (process.env.BING_SITE_VERIFICATION) verification.other = { 'msvalidate.01': process.env.BING_SITE_VERIFICATION };

  return {
    title: base.title,
    description: base.description,
    keywords: base.keywords ?? DEFAULT_KEYWORDS,
    category: 'sports',
    metadataBase: new URL(baseUrl),
    alternates,
    ...(Object.keys(verification).length ? { verification } : {}),
    robots: base.noIndex
      ? { index: false, follow: false }
      : {
          index: true,
          follow: true,
          googleBot: { index: true, follow: true, 'max-image-preview': 'large', 'max-snippet': -1 },
        },
    openGraph: {
      title: base.title,
      description: base.description,
      url,
      siteName: 'PredictPro',
      images: [{ url: imageUrl, width: 1200, height: 630, alt: 'PredictPro — verified football predictions' }],
      type: 'website',
      locale: 'en_US',
      alternateLocale: [],
    },
    twitter: {
      card: 'summary_large_image',
      title: base.title,
      description: base.description,
      images: [imageUrl],
    },
  } satisfies Metadata;
}

export function getBaseUrl(): string {
  const raw = process.env.APP_URL || 'http://localhost:3000';
  return toAbsoluteUrl(raw);
}