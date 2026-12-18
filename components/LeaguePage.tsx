import Link from 'next/link';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { prisma } from '@/lib/prisma';
import { breadcrumbJsonLd, serializeJsonLd } from '@/lib/seo/structured-data';
import { LEAGUES, type LeagueInfo } from '@/lib/seo/leagues';
import { isPubliclyVisible } from '@/lib/predictions/daily';

export const dynamic = 'force-dynamic';

/**
 * Data-driven league landing page. Shows only publicly visible published
 * selections and settled archive results for the league; subscriber-only
 * content is never rendered. Empty states are honest — no fabricated data.
 */
export default async function LeaguePage({ league }: { league: LeagueInfo }) {
  const now = new Date();
  let upcoming: { match: string; prediction: string; kickoff: Date | null }[] = [];
  let recent: { title: string; outcome: string; updatedAt: Date }[] = [];
  try {
    const posts = await prisma.predictionPost.findMany({
      where: { status: 'published', items: { some: { league: league.dbName } } },
      orderBy: { scheduledAt: 'desc' },
      take: 20,
      include: { items: { where: { league: league.dbName } } },
    });
    upcoming = posts
      .filter((p) => isPubliclyVisible(p as any, now))
      .flatMap((p) => p.items.map((i) => ({
        match: i.match || `${i.homeTeam ?? ''} vs ${i.awayTeam ?? ''}`,
        prediction: i.prediction,
        kickoff: i.matchDateTime || i.kickoffTime,
      })))
      .slice(0, 10);
    const archived = await prisma.predictionPost.findMany({
      where: { status: 'archived', outcome: { in: ['won', 'lost', 'void'] }, items: { some: { league: league.dbName } } },
      orderBy: { updatedAt: 'desc' },
      take: 10,
      select: { title: true, outcome: true, updatedAt: true },
    });
    recent = archived;
  } catch {
    // Public page must render even if the database is unavailable.
  }

  const breadcrumbs = breadcrumbJsonLd([
    { name: 'Home', href: '/' },
    { name: 'Football Predictions', href: '/football-predictions' },
    { name: league.name, href: `/leagues/${league.slug}` },
  ]);

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbs) }} />
      <Header />
      <main className="section" style={{ paddingBottom: 56 }}>
        <div className="container" style={{ maxWidth: 860 }}>
          <div className="eyebrow" style={{ marginBottom: 18 }}>LEAGUE</div>
          <h1 className="display" style={{ fontSize: 'clamp(32px, 5vw, 52px)', maxWidth: 700 }}>
            {league.name} predictions
          </h1>
          <p style={{ maxWidth: 680, marginTop: 20, fontSize: 17, color: 'var(--chalk-muted)', lineHeight: 1.7 }}>
            {league.intro}
          </p>
          <p style={{ color: 'var(--chalk-muted)', fontSize: 13, marginTop: 12 }}>
            Updated {now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}.
            Public preview selections only — subscribers receive full tips with booking codes.
          </p>

          <h2 style={{ fontSize: 24, marginTop: 40, marginBottom: 16 }}>Upcoming {league.name} selections</h2>
          {upcoming.length > 0 ? (
            <div style={{ display: 'grid', gap: 12 }}>
              {upcoming.map((item, idx) => (
                <div key={idx} style={{ padding: 16, border: '1px solid rgba(243,245,236,0.1)', borderRadius: 8, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <span>{item.match}{item.kickoff ? ` — ${new Date(item.kickoff).toLocaleString('en-GB', { timeZone: 'UTC' })} UTC` : ''}</span>
                  <strong>{item.prediction}</strong>
                </div>
              ))}
            </div>
          ) : (
            <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.7 }}>
              No public {league.name} selections are published right now. Check{' '}
              <Link href="/predictions/today">today&apos;s predictions</Link> or{' '}
              <Link href="/predictions/tomorrow">tomorrow&apos;s predictions</Link> — new tips are published before every matchday.
            </p>
          )}

          <h2 style={{ fontSize: 24, marginTop: 40, marginBottom: 16 }}>Recent settled {league.name} results</h2>
          {recent.length > 0 ? (
            <ul style={{ lineHeight: 1.9, color: 'var(--chalk-muted)', paddingLeft: 20 }}>
              {recent.map((r, idx) => (
                <li key={idx}>{r.title} — <strong>{r.outcome.toUpperCase()}</strong></li>
              ))}
            </ul>
          ) : (
            <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.7 }}>
              No settled {league.name} predictions in the archive yet. Our full won/lost/void record is in the{' '}
              <Link href="/archive">results archive</Link>.
            </p>
          )}

          <h2 style={{ fontSize: 24, marginTop: 40, marginBottom: 16 }}>Betting markets and guides</h2>
          <p style={{ color: 'var(--chalk-muted)', lineHeight: 1.8 }}>
            Explore <Link href="/betting-tips/btts">BTTS tips</Link>,{' '}
            <Link href="/betting-tips/over-2-5-goals">over 2.5 goals</Link>,{' '}
            <Link href="/betting-tips/double-chance">double chance</Link> and our{' '}
            <Link href="/guides">betting guides</Link>. Other leagues:{' '}
            {LEAGUES.filter((l) => l.slug !== league.slug).map((l, i, arr) => (
              <span key={l.slug}>
                <Link href={`/leagues/${l.slug}`}>{l.name} predictions</Link>{i < arr.length - 1 ? ', ' : '.'}
              </span>
            ))}
          </p>
          <div style={{ marginTop: 32, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <Link href="/pricing" className="btn btn-primary">See subscription plans</Link>
            <Link href="/football-predictions" className="btn btn-ghost">All predictions</Link>
          </div>
          <p style={{ color: 'var(--chalk-muted)', fontSize: 13, marginTop: 24 }}>
            18+ only. Predictions are opinions, not guarantees — please gamble responsibly.
          </p>
        </div>
      </main>
      <Footer />
    </>
  );
}
