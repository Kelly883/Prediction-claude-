import Link from 'next/link';
import { notFound } from 'next/navigation';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { buildMetadata } from '@/lib/seo/metadata';
import { articleJsonLd, breadcrumbJsonLd, serializeJsonLd } from '@/lib/seo/structured-data';
import { GUIDES } from '@/lib/seo/content';

export function generateStaticParams() {
  return GUIDES.map((g) => ({ slug: g.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const guide = GUIDES.find((g) => g.slug === slug);
  if (!guide) return buildMetadata({ title: 'Guide not found | PredictPro', description: 'Guide not found.', pathname: '/guides', noIndex: true });
  return buildMetadata({ title: `${guide.title} | PredictPro`, description: guide.description, pathname: `/guides/${guide.slug}` });
}

export default async function GuidePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const guide = GUIDES.find((g) => g.slug === slug);
  if (!guide) notFound();
  const breadcrumbs = breadcrumbJsonLd([
    { name: 'Home', href: '/' },
    { name: 'Guides', href: '/guides' },
    { name: guide.title, href: `/guides/${guide.slug}` },
  ]);
  const article = articleJsonLd({
    title: guide.title,
    description: guide.description,
    publishedAt: '2026-12-18',
    authorName: 'PredictPro Editorial',
    pathname: `/guides/${guide.slug}`,
  });
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbs) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(article) }} />
      <Header />
      <main className="section">
        <article className="container" style={{ maxWidth: 760 }}>
          <div className="eyebrow" style={{ marginBottom: 14 }}>GUIDE</div>
          <h1 className="display" style={{ fontSize: 34, marginBottom: 16 }}>{guide.title}</h1>
          <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.8, marginBottom: 24 }}>{guide.intro}</p>
          {guide.sections.map((s) => (
            <section key={s.heading} style={{ marginBottom: 28 }}>
              <h2 style={{ fontSize: 22, marginBottom: 10 }}>{s.heading}</h2>
              {s.paragraphs.map((p, i) => (
                <p key={i} style={{ color: 'var(--chalk-muted)', lineHeight: 1.8, marginBottom: 12 }}>{p}</p>
              ))}
            </section>
          ))}
          <p style={{ lineHeight: 1.8 }}>
            See <Link href="/predictions/today">today&apos;s football predictions</Link>, browse{' '}
            <Link href="/betting-tips">betting tips by market</Link>, or check our{' '}
            <Link href="/archive">transparent results archive</Link>. 18+ only — please gamble responsibly.
          </p>
        </article>
      </main>
      <Footer />
    </>
  );
}
