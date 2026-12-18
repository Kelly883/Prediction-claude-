import Link from 'next/link';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { buildMetadata } from '@/lib/seo/metadata';
import { breadcrumbJsonLd, serializeJsonLd } from '@/lib/seo/structured-data';
import { GUIDES } from '@/lib/seo/content';

export const metadata = buildMetadata({
  title: 'Football Betting Guides — Odds, BTTS, Accumulators Explained | PredictPro',
  description: 'Original educational guides on football odds, BTTS, over/under goals, double chance, accumulators, prediction confidence and evaluating tipster statistics.',
  pathname: '/guides',
});

export default function GuidesPage() {
  const breadcrumbs = breadcrumbJsonLd([{ name: 'Home', href: '/' }, { name: 'Guides', href: '/guides' }]);
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbs) }} />
      <Header />
      <main className="section">
        <div className="container" style={{ maxWidth: 820 }}>
          <div className="eyebrow" style={{ marginBottom: 14 }}>LEARN</div>
          <h1 className="display" style={{ fontSize: 36, marginBottom: 16 }}>Football betting guides</h1>
          <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.7, marginBottom: 32 }}>
            Understand the markets before you bet on them. These guides explain how football odds and
            prediction markets work, and how to judge any tipster — including us — honestly.
          </p>
          <div style={{ display: 'grid', gap: 16 }}>
            {GUIDES.map((g) => (
              <article key={g.slug} style={{ padding: 20, border: '1px solid rgba(243,245,236,0.1)', borderRadius: 8 }}>
                <h2 style={{ fontSize: 20, marginBottom: 8 }}>
                  <Link href={`/guides/${g.slug}`}>{g.title}</Link>
                </h2>
                <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.6 }}>{g.description}</p>
              </article>
            ))}
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
