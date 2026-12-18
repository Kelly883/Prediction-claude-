import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { getCmsSections } from '@/lib/cms';
import { buildMetadata } from '@/lib/seo/metadata';
import { faqJsonLd, serializeJsonLd } from '@/lib/seo/structured-data';

export const metadata = buildMetadata({
  title: 'Football Predictions FAQ — Plans, Booking Codes & Billing | PredictPro',
  description: 'Answers about PredictPro football prediction subscriptions: plans, booking codes, payment options, renewals and responsible gambling.',
  pathname: '/faq',
});
export const dynamic = 'force-dynamic';

// Same CMS convention as /terms and /privacy: { heading?, body? } blocks
// under page="faq", editable at /admin/cms.
export default async function FaqPage() {
  const sections = await getCmsSections('faq');
  const keys = Object.keys(sections);

  const faqItems = keys
    .map((key) => sections[key] as { heading?: string; body?: string })
    .filter((b) => b.heading && b.body)
    .map((b) => ({ question: b.heading as string, answer: b.body as string }));

  return (
    <>
      {faqItems.length > 0 && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(faqJsonLd(faqItems)) }}
        />
      )}
      <Header />
      <section className="section">
        <div className="container" style={{ maxWidth: 720 }}>
          <div className="eyebrow" style={{ marginBottom: 14 }}>QUESTIONS</div>
          <h1 className="display" style={{ fontSize: 36, marginBottom: 24 }}>FAQ</h1>

          {keys.length === 0 ? (
            <p style={{ color: 'var(--chalk-muted)' }}>
              This page is managed from the admin CMS and hasn't been published yet.
            </p>
          ) : (
            keys.map((key) => {
              const block = sections[key] as { heading?: string; body?: string };
              return (
                <div key={key} style={{ marginBottom: 28 }}>
                  {block.heading && <h2 style={{ fontSize: 18, marginBottom: 8 }}>{block.heading}</h2>}
                  {block.body && <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.7 }}>{block.body}</p>}
                </div>
              );
            })
          )}
        </div>
      </section>
      <Footer />
    </>
  );
}
