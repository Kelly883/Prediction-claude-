import Link from 'next/link';
import { notFound } from 'next/navigation';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { buildMetadata } from '@/lib/seo/metadata';
import { breadcrumbJsonLd, serializeJsonLd } from '@/lib/seo/structured-data';
import { GUIDES, MARKET_PAGES } from '@/lib/seo/content';

export function generateStaticParams() {
  return MARKET_PAGES.map((m) => ({ market: m.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ market: string }> }) {
  const { market } = await params;
  const page = MARKET_PAGES.find((m) => m.slug === market);
  if (!page) return buildMetadata({ title: 'Market not found | PredictPro', description: 'Market not found.', pathname: '/betting-tips', noIndex: true });
  return buildMetadata({ title: `${page.title} | PredictPro`, description: page.description, pathname: `/betting-tips/${page.slug}` });
}

export default async function MarketPage({ params }: { params: Promise<{ market: string }> }) {
  const { market } = await params;
  const page = MARKET_PAGES.find((m) => m.slug === market);
  if (!page) notFound();
  const guide = GUIDES.find((g) => g.slug === page.guideSlug);
  const breadcrumbs = breadcrumbJsonLd([
    { name: 'Home', href: '/' },
    { name: 'Betting Tips', href: '/betting-tips' },
    { name: page.title, href: `/betting-tips/${page.slug}` },
  ]);
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbs) }} />
      <Header />
      <main className="section">
        <article className="container" style={{ maxWidth: 760 }}>
          <div className="eyebrow" style={{ marginBottom: 14 }}>BETTING TIPS</div>
          <h1 className="display" style={{ fontSize: 34, marginBottom: 16 }}>{page.title}</h1>
          <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.8, marginBottom: 24 }}>{page.intro}</p>
          <h2 style={{ fontSize: 22, marginBottom: 12 }}>How we approach this market</h2>
          <ul style={{ color: 'var(--chalk-muted)', lineHeight: 1.8, marginBottom: 28, paddingLeft: 20 }}>
            {page.points.map((point) => <li key={point}>{point}</li>)}
          </ul>
          <p style={{ lineHeight: 1.8 }}>
            See <Link href="/predictions/today">today&apos;s predictions</Link> and{' '}
            <Link href="/predictions/tomorrow">tomorrow&apos;s predictions</Link>
            {guide && <> , read our guide: <Link href={`/guides/${guide.slug}`}>{guide.title}</Link></>}, and
            verify our record in the <Link href="/archive">results archive</Link> before subscribing via{' '}
            <Link href="/pricing">pricing plans</Link>.
          </p>
          <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.8, marginTop: 16 }}>
            18+ only. Predictions are opinions, not guarantees — please gamble responsibly and never bet
            more than you can afford to lose.
          </p>
        </article>
      </main>
      <Footer />
    </>
  );
}
