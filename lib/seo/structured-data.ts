import { getBaseUrl } from './metadata';

export const ORG_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'Organization',
  name: 'PredictPro',
  url: getBaseUrl(),
  description: 'Football prediction subscription platform',
};

export const WEBSITE_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'WebSite',
  name: 'PredictPro',
  url: getBaseUrl(),
  description: 'Football prediction subscriptions with real booking codes',
};

/**
 * Serializes structured data for safe embedding inside a `<script type=
 * "application/ld+json">` element.
 *
 * `JSON.stringify` alone is NOT safe for HTML script context: a value
 * containing `</script>` (or `<!--`) terminates the script element and lets a
 * subsequent payload execute. Escaping `<`, `>`, `&` and the U+2028/U+2029
 * line separators keeps the JSON valid while making element breakout
 * impossible. Use this for every JSON-LD `dangerouslySetInnerHTML`.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function breadcrumbJsonLd(items: { name: string; href: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: item.href.startsWith('http') ? item.href : `${getBaseUrl()}${item.href}`,
    })),
  };
}

export function articleJsonLd(params: {
  title: string;
  description: string;
  publishedAt: string;
  updatedAt?: string;
  authorName?: string;
  pathname: string;
}) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: params.title,
    description: params.description,
    datePublished: params.publishedAt,
    dateModified: params.updatedAt || params.publishedAt,
    author: params.authorName ? { '@type': 'Person', name: params.authorName } : undefined,
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': `${getBaseUrl()}${params.pathname}`,
    },
  };
}

export function faqJsonLd(items: { question: string; answer: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.answer,
      },
    })),
  };
}
