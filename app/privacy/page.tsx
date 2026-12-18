import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { getCmsSections } from '@/lib/cms';
import { buildMetadata } from '@/lib/seo/metadata';
import { PRIVACY_FALLBACK } from '@/lib/legal-content';

// Queries the DB directly (no static content to prerender at build time,
// and no DB connection guaranteed to exist during CI/build anyway).
export const dynamic = 'force-dynamic';

export const metadata = buildMetadata({
  title: 'Privacy Policy | PredictPro',
  description: 'How PredictPro collects, uses, shares and protects personal data, and your rights.',
  pathname: '/privacy',
});

// CMS-controlled per PRD Section 10. Same content convention as /terms.
export default async function PrivacyPage() {
  const sections = await getCmsSections('privacy');
  const keys = Object.keys(sections);

  return (
    <>
      <Header />
      <section className="section">
        <div className="container" style={{ maxWidth: 720 }}>
          <h1 className="display" style={{ fontSize: 36, marginBottom: 24 }}>Privacy Policy</h1>

          {keys.length === 0 ? (
            PRIVACY_FALLBACK.map((block) => (
              <div key={block.heading} style={{ marginBottom: 28 }}>
                <h2 style={{ fontSize: 18, marginBottom: 8 }}>{block.heading}</h2>
                <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.7 }}>{block.body}</p>
              </div>
            ))
          ) : (
            keys.map((key) => {
              const block = sections[key] as { heading?: string; body?: string };
              return (
                <div key={key} style={{ marginBottom: 32 }}>
                  {block.heading && <h2 style={{ fontSize: 20, marginBottom: 8 }}>{block.heading}</h2>}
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
