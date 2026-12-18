import Link from 'next/link';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { buildMetadata } from '@/lib/seo/metadata';
import { breadcrumbJsonLd, serializeJsonLd } from '@/lib/seo/structured-data';
import { MARKET_PAGES } from '@/lib/seo/content';

export const metadata = buildMetadata({
  title: 'Football Betting Tips by Market — BTTS, Over 2.5, Double Chance | PredictPro',
  description: 'Football betting tips organised by market: BTTS, over/under 2.5 goals, double chance, match winner and correct score, with guides and transparent results.',
  pathname: '/betting-tips',
});

export default function BettingTipsPage() {
  const breadcrumbs = breadcrumbJsonLd([{ name: 'Home', href: '/' }, { name: 'Betting Tips', href: '/betting-tips' }]);
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbs) }} />
      <Header />
      <main className="section">
        <div className="container" style={{ maxWidth: 820 }}>
          <div className="eyebrow" style={{ marginBottom: 14 }}>BETTING TIPS</div>
          <h1 className="display" style={{ fontSize: 36, marginBottom: 16 }}>Football betting tips by market</h1>
          <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.7, marginBottom: 32 }}>
            Explore the markets our prediction engine supports. Each page explains how the market works
            and how we approach it — then see <Link href="/predictions/today">today&apos;s predictions</Link> and
            our <Link href="/archive">settled results archive</Link>.
          </p>
          <div style={{ display: 'grid', gap: 16 }}>
            {MARKET_PAGES.map((m) => (
              <article key={m.slug} style={{ padding: 20, border: '1px solid rgba(243,245,236,0.1)', borderRadius: 8 }}>
                <h2 style={{ fontSize: 20, marginBottom: 8 }}>
                  <Link href={`/betting-tips/${m.slug}`}>{m.title}</Link>
                </h2>
                <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.6 }}>{m.description}</p>
              </article>
            ))}
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
