'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { apiJson } from '@/lib/api-client';

type Me = { role: 'admin' | 'user' | 'superadmin' };
type MediaAsset = { id: string };
type PostDetail = {
  id: string;
  title: string;
  scheduledAt: string;
  locked: boolean;
  matchCount?: number;
  bookingCode?: string;
  bodyNotes?: string | null;
  items?: {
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
  }[];
  media?: MediaAsset[];
};

export default function PredictionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [me, setMe] = useState<Me | null>(null);
  const [post, setPost] = useState<PostDetail | null>(null);
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiJson<Me>('/api/me').then(setMe).catch(() => {});
    apiJson<PostDetail>(`/api/predictions/${id}`)
      .then(setPost)
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    if (!post || post.locked || !post.media) return;
    post.media.forEach((asset) => {
      apiJson<{ url: string }>(`/api/media/${asset.id}/signed-url`)
        .then((data) => setImageUrls((prev) => ({ ...prev, [asset.id]: data.url })))
        .catch(() => {});
    });
  }, [post]);

  if (loading) {
    return (
      <>
        <div className="container section">Loading…</div>
      </>
    );
  }

  if (!post) {
    return (
      <>
        <div className="container section">Not found.</div>
      </>
    );
  }

  return (
    <div style={{ maxWidth: 640 }}>
      <Link href="/dashboard" style={{ fontSize: 13, color: 'var(--chalk-muted)' }}>← Back to dashboard</Link>

          <h1 className="display" style={{ fontSize: 28, marginTop: 16, marginBottom: 4 }}>{post.title}</h1>
          <p className="mono" style={{ fontSize: 13, color: 'var(--chalk-muted)', marginBottom: 24 }}>
            {new Date(post.scheduledAt).toLocaleString()}
          </p>

          {post.locked ? (
            <div className="card" style={{ textAlign: 'center' }}>
              <p style={{ color: 'var(--floodlight)', marginBottom: 16 }}>
                🔒 {post.matchCount} matches — subscribe to unlock this tip
              </p>
              <Link href="/dashboard/plans" className="btn btn-primary">See plans</Link>
            </div>
          ) : (
            <div className="card">
              <p className="mono" style={{ fontSize: 14, marginBottom: 16 }}>
                Booking code: <span style={{ color: 'var(--floodlight)' }}>{post.bookingCode}</span>
              </p>

              {post.bodyNotes && <p style={{ color: 'var(--chalk-muted)', fontSize: 14, marginBottom: 16 }}>{post.bodyNotes}</p>}

              <div style={{ display: 'grid', gap: 8, marginBottom: post.media?.length ? 20 : 0 }}>
                {post.items?.map((item) => (
                  <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, padding: '8px 0', borderTop: '1px solid rgba(243,245,236,0.08)' }}>
                    <div>
                      <span style={{ fontWeight: 600, color: 'var(--chalk)' }}>
                        {(item.homeTeam && item.awayTeam) ? `${item.homeTeam} vs ${item.awayTeam}` : item.match}
                      </span>
                      {item.league && (
                        <span style={{ fontSize: 11, color: 'var(--chalk-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                          {item.league}
                        </span>
                      )}
                      {item.kickoffTime && (
                        <span style={{ fontSize: 10, color: 'var(--chalk-muted)', fontFamily: 'var(--font-mono), monospace', marginLeft: 6 }}>
                          {new Date(item.kickoffTime).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' })}
                        </span>
                      )}
                      {item.odds && (
                        <span style={{ fontSize: 10, color: 'var(--chalk-muted)', fontFamily: 'var(--font-mono), monospace', marginLeft: 6 }}>
                          Odds {item.odds.toFixed(2)}
                        </span>
                      )}
                    </div>
                    <span className="mono" style={{ color: 'var(--floodlight)' }}>{item.prediction}</span>
                  </div>
                ))}
              </div>

              {post.items?.some((i) => i.analysis) && (
                <div style={{ marginTop: 20, padding: 12, background: 'rgba(24, 201, 100, 0.05)', borderRadius: 4, border: '1px solid rgba(24, 201, 100, 0.15)' }}>
                  <p style={{ fontSize: 11, color: '#10b981', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8 }}>Match Analysis</p>
                  {post.items
                    .filter((i) => i.analysis)
                    .map((i) => (
                      <div key={i.id} style={{ marginBottom: 6, fontSize: 13, color: 'var(--chalk-muted)' }}>
                        <span style={{ fontWeight: 600, color: 'var(--chalk)' }}>
                          {(i.homeTeam && i.awayTeam) ? `${i.homeTeam} vs ${i.awayTeam}` : i.match}
                        </span>{' '}
                        {i.analysis}
                      </div>
                    ))}
                </div>
              )}

              {post.media?.map((asset) =>
                imageUrls[asset.id] ? (
                  <Image
                    key={asset.id}
                    src={imageUrls[asset.id]}
                    alt=""
                    fill
                    sizes="(max-width: 768px) 100vw, 50vw"
                    style={{ width: '100%', borderRadius: 4, marginTop: 12, objectFit: 'cover' }}
                  />
                ) : null,
              )}
            </div>
          )}
    </div>
  );
}
