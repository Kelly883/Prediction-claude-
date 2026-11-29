'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiJson } from '@/lib/api-client';

type SubscriptionView = {
  id: string;
  status: string;
  autoRenew: boolean;
  endAt: string;
  plan: { name: string; durationDays: number };
} | null;

type PredictionItem = {
  id: string;
  match?: string | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
  league?: string | null;
  kickoffTime?: string | null;
  odds?: number | null;
  analysis?: string | null;
  prediction: string;
  matchDateTime?: string | null;
};
type PredictionView = {
  id: string;
  title: string;
  scheduledAt: string;
  locked: boolean;
  matchCount?: number;
  bookingCode?: string;
  items?: PredictionItem[];
};

export default function DashboardPredictionsPage() {
  const [loading, setLoading] = useState(true);
  const [subscription, setSubscription] = useState<SubscriptionView>(null);
  const [predictions, setPredictions] = useState<PredictionView[]>([]);

  useEffect(() => {
    Promise.all([
      apiJson<SubscriptionView>('/api/me/subscription'),
      apiJson<PredictionView[]>('/api/predictions'),
    ])
      .then(([subData, predData]) => {
        setSubscription(subData);
        setPredictions(predData);
      })
      .finally(() => setLoading(false));
  }, []);

  const hasActiveSubscription = Boolean(subscription && subscription.status === 'active');

  if (loading) {
    return <div className="admin-loading">Loading predictions…</div>;
  }

  function formatKickoff(kickoffTime?: string | null): string {
    if (!kickoffTime) return 'TBD';
    return new Date(kickoffTime).toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Africa/Lagos',
    });
  }

  // Flatten every unlocked post's items into individual match cards,
  // sorted by kick-off time (earliest first). Locked posts are shown as
  // single locked cards — their items are never revealed.
  const matchCards: { post: PredictionView; item: PredictionItem }[] = [];
  const lockedPosts: PredictionView[] = [];

  for (const p of predictions) {
    if (p.locked) {
      lockedPosts.push(p);
      continue;
    }
    for (const item of p.items ?? []) {
      matchCards.push({ post: p, item });
    }
  }

  matchCards.sort((a, b) => {
    const ta = a.item.kickoffTime ? new Date(a.item.kickoffTime).getTime() : Infinity;
    const tb = b.item.kickoffTime ? new Date(b.item.kickoffTime).getTime() : Infinity;
    return ta - tb;
  });

  return (
    <div style={{ maxWidth: 900 }}>
      <div className="eyebrow" style={{ marginBottom: 6 }}>PREDICTIONS</div>
      <h1 className="display" style={{ fontSize: 28, marginBottom: 24 }}>Match Tips</h1>

      {!hasActiveSubscription && (
        <div className="card" style={{ marginBottom: 24, borderColor: 'rgba(245, 179, 53, 0.35)' }}>
          <h2 style={{ fontSize: 18, marginBottom: 8 }}>Subscribe to unlock predictions</h2>
          <p style={{ color: 'var(--chalk-muted)', marginBottom: 16 }}>
            Get full access to match predictions, booking codes, and slip screenshots by choosing a plan.
          </p>
          <Link href="/dashboard/plans" className="btn btn-primary">
            Subscribe Now
          </Link>
        </div>
      )}

      {lockedPosts.length > 0 && (
        <div>
          <div className="eyebrow" style={{ marginBottom: 6, color: 'var(--floodlight)' }}>Locked — Subscribe to Unlock</div>
          <div style={{ display: 'grid', gap: 12 }}>
            {lockedPosts.map((p) => (
              <div
                key={p.id}
                style={{
                  padding: 16,
                  background: 'var(--pitch)',
                  borderRadius: 4,
                  border: '1px solid rgba(243,245,236,0.1)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
                  <Link href={`/dashboard/predictions/${p.id}`} style={{ color: 'var(--chalk)', textDecoration: 'none' }}>
                    <strong>{p.title}</strong>
                  </Link>
                </div>
                <div style={{ marginTop: 10 }}>
                  <p style={{ fontSize: 13, color: 'var(--floodlight)', marginBottom: 8 }}>
                    🔒 {p.matchCount} matches — locked
                  </p>
                  {!hasActiveSubscription ? (
                    <Link href="/dashboard/plans" className="btn btn-primary" style={{ padding: '8px 12px', fontSize: 12 }}>
                      Subscribe to unlock
                    </Link>
                  ) : (
                    <p style={{ fontSize: 12, color: 'var(--chalk-muted)' }}>
                      Your current plan does not cover this prediction.
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card">
        {matchCards.length === 0 && lockedPosts.length === 0 ? (
          <p style={{ color: 'var(--chalk-muted)' }}>No predictions published yet.</p>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            {matchCards.map(({ post, item }) => (
              <div
                key={item.id}
                style={{
                  padding: 16,
                  background: 'var(--pitch)',
                  borderRadius: 4,
                  border: '1px solid rgba(243,245,236,0.1)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <Link href={`/dashboard/predictions/${post.id}`} style={{ color: 'var(--chalk)', textDecoration: 'none' }}>
                      <strong>
                        {(item.homeTeam && item.awayTeam) ? `${item.homeTeam} vs ${item.awayTeam}` : item.match}
                      </strong>
                    </Link>
                    {item.league && (
                      <span style={{ fontSize: 11, color: 'var(--chalk-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        {item.league}
                      </span>
                    )}
                  </div>
                  <span className="mono" style={{ fontSize: 12, color: 'var(--chalk-muted)', fontWeight: 600 }}>
                    {formatKickoff(item.kickoffTime)}
                  </span>
                </div>

                {post.bookingCode && (
                  <p className="mono" style={{ fontSize: 13, color: 'var(--chalk-muted)', marginBottom: 8 }}>
                    Booking code: <span style={{ color: 'var(--floodlight)' }}>{post.bookingCode}</span>
                  </p>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                  {item.odds && (
                    <span className="mono" style={{ fontSize: 12, color: 'var(--chalk-muted)', fontFamily: 'var(--font-mono), monospace' }}>
                      Odds {item.odds.toFixed(2)}
                    </span>
                  )}
                  <span className="mono" style={{ color: 'var(--chalk-muted)' }}>{item.prediction}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
