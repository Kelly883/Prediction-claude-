'use client';

import { useEffect, useState } from 'react';
import { apiJson } from '@/lib/api-client';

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
  outcome?: string;
};

export default function DashboardArchivePage() {
  const [loading, setLoading] = useState(true);
  const [predictions, setPredictions] = useState<PredictionView[]>([]);

  useEffect(() => {
    apiJson<PredictionView[]>('/api/predictions/archive')
      .then(setPredictions)
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="admin-loading">Loading archive…</div>;
  }

  function formatKickoff(kickoffTime?: string | null): string {
    if (!kickoffTime) return 'TBD';
    return new Date(kickoffTime).toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Africa/Lagos',
    });
  }

  function statusStyle(outcome: string) {
    const isWon = outcome === 'won';
    return {
      background: isWon ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)',
      color: isWon ? '#10b981' : '#ef4444',
    };
  }

  // Flatten every unlocked post's items into individual match cards,
  // sorted by kick-off time (earliest first). Locked posts show no items.
  const matchCards: { post: PredictionView; item: PredictionItem }[] = [];

  for (const p of predictions) {
    if (p.locked) continue;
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
      <div className="eyebrow" style={{ marginBottom: 6 }}>ARCHIVE</div>
      <h1 className="display" style={{ fontSize: 28, marginBottom: 24 }}>Prediction Archive</h1>

      <div className="card">
        {predictions.length === 0 ? (
          <p style={{ color: 'var(--chalk-muted)' }}>No archived predictions yet.</p>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            {matchCards.length === 0 ? (
              <p style={{ color: 'var(--chalk-muted)' }}>
                All archived predictions are locked — subscribe to unlock match details.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: 12 }}>
                {matchCards.map(({ post, item }) => {
                  const s = statusStyle(post.outcome ?? 'pending');
                  return (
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
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                          <span style={{ fontWeight: 600, color: 'var(--chalk)' }}>
                            {(item.homeTeam && item.awayTeam) ? `${item.homeTeam} vs ${item.awayTeam}` : item.match}
                          </span>
                          {item.league && (
                            <span style={{ fontSize: 11, color: 'var(--chalk-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                              {item.league}
                            </span>
                          )}
                        </div>
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            textTransform: 'uppercase',
                            padding: '2px 8px',
                            borderRadius: 999,
                            background: s.background,
                            color: s.color,
                          }}
                        >
                          {post.outcome?.toUpperCase() ?? 'PENDING'}
                        </span>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                        <span className="mono" style={{ fontSize: 12, color: 'var(--chalk-muted)', fontWeight: 600 }}>
                          {formatKickoff(item.kickoffTime)}
                        </span>
                        {post.bookingCode && (
                          <p className="mono" style={{ fontSize: 13, color: 'var(--chalk-muted)', marginBottom: 8 }}>
                            Booking code: <span style={{ color: 'var(--floodlight)' }}>{post.bookingCode}</span>
                          </p>
                        )}
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                        {item.odds && (
                          <span className="mono" style={{ fontSize: 12, color: 'var(--chalk-muted)', fontFamily: 'var(--font-mono), monospace' }}>
                            Odds {item.odds.toFixed(2)}
                          </span>
                        )}
                        <span className="mono" style={{ color: 'var(--chalk-muted)' }}>{item.prediction}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
