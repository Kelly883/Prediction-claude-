import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { buildMetadata } from '@/lib/seo/metadata';
import { breadcrumbJsonLd, serializeJsonLd } from '@/lib/seo/structured-data';
import { REFUND_POLICY } from '@/lib/legal-content';

export const metadata = buildMetadata({
  title: 'Refund & Cancellation Policy | PredictPro',
  description: 'PredictPro refund and cancellation policy: subscriptions, auto-renewal cancellation, duplicate charges and how to request a refund.',
  pathname: '/refund-policy',
});

export default function RefundPolicyPage() {
  const breadcrumbs = breadcrumbJsonLd([{ name: 'Home', href: '/' }, { name: 'Refund Policy', href: '/refund-policy' }]);
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbs) }} />
      <Header />
      <main className="section">
        <div className="container" style={{ maxWidth: 720 }}>
          <h1 className="display" style={{ fontSize: 36, marginBottom: 24 }}>Refund &amp; Cancellation Policy</h1>
          {REFUND_POLICY.map((s) => (
            <section key={s.heading} style={{ marginBottom: 28 }}>
              <h2 style={{ fontSize: 18, marginBottom: 8 }}>{s.heading}</h2>
              <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.7 }}>{s.body}</p>
            </section>
          ))}
        </div>
      </main>
      <Footer />
    </>
  );
}
