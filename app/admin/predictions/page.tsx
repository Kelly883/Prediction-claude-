'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiJson } from '@/lib/api-client';
import { useHasPermission } from '@/lib/use-permissions';
import { PERMISSIONS } from '@/lib/permissions';
import {
  Plus,
  Upload,
  Trash2,
  Edit,
  CheckCircle2,
  Calendar,
  Image as ImageIcon,
  ChevronRight,
  X,
  ShieldAlert,
  Archive,
} from 'lucide-react';

type MediaAsset = { id: string; storageKey: string };
type SubscriptionPlan = {
  id: string;
  name: string;
  durationDays: number;
  priceNGN: string;
  priceUSDOverride: string | null;
  isActive: boolean;
};
type Post = {
  id: string;
  title: string;
  status: string;
  scheduledAt: string;
  bookingCode: string;
  visibility: 'plan_specific' | 'subscribers' | 'free_window';
  planIds?: string[];
  items?: MatchItem[];
  media?: MediaAsset[];
};

const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/jpg'];

const TIME_OPTIONS = [
  '09:00',
  '10:00',
  '11:00',
  '12:00',
  '13:00',
  '14:00',
  '15:00',
  '16:00',
  '17:00',
  '18:00',
  '19:00',
  '20:00',
  '21:00',
  '21:30',
  '22:00',
];

const LEAGUE_OPTIONS = [
  'Premier League',
  'La Liga',
  'Serie A',
  'Bundesliga',
  'Ligue 1',
  'Championship',
  'Eredivisie',
  'Primeira Liga',
  'Champions League',
  'Europa League',
  'Other',
];

type MatchItem = {
  homeTeam: string;
  awayTeam: string;
  league: string;
  kickoffTime: string;
  pick: string;
  odds: string;
  analysis: string;
};

const emptyItem = (): MatchItem => ({
  homeTeam: '',
  awayTeam: '',
  league: '',
  kickoffTime: '',
  pick: '',
  odds: '',
  analysis: '',
});

export default function AdminPredictionsPage() {
  const canManagePredictions = useHasPermission(PERMISSIONS.pages.predictions);

  const [posts, setPosts] = useState<Post[]>([]);
  const [availablePlans, setAvailablePlans] = useState<SubscriptionPlan[]>([]);
  const [loading, setLoading] = useState(true);

  const [showManualForm, setShowManualForm] = useState(false);

  const [title, setTitle] = useState('');
  const [scheduledDate, setScheduledDate] = useState(new Date().toISOString().split('T')[0]);
  const [scheduledTime, setScheduledTime] = useState('');
  const [bookingCode, setBookingCode] = useState('');
  const [visibility, setVisibility] = useState<'plan_specific' | 'subscribers' | 'free_window'>('subscribers');
  const [selectedPlanIds, setSelectedPlanIds] = useState<string[]>([]);
  const [items, setItems] = useState<MatchItem[]>([emptyItem()]);

  const [error, setError] = useState<string | null>(null);
  const [itemErrors, setItemErrors] = useState<string[][]>([]);
  const [saving, setSaving] = useState(false);

  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  function load() {
    apiJson<Post[]>('/api/admin/predictions')
      .then(setPosts)
      .finally(() => setLoading(false));
    apiJson<SubscriptionPlan[]>('/api/plans')
      .then(setAvailablePlans)
      .catch(() => {});
  }

  useEffect(load, []);

  function handleVisibilityChange(value: 'plan_specific' | 'subscribers' | 'free_window') {
    setVisibility(value);
    if (value === 'plan_specific') {
      setSelectedPlanIds([]);
    } else if (value === 'subscribers') {
      setSelectedPlanIds(availablePlans.map((p) => p.id));
    } else {
      setSelectedPlanIds([]);
    }
  }

  async function createPost(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setItemErrors([]);

    try {
      // Top-level required checks
      if (!title.trim()) {
        setError('Post Title is required.');
        return;
      }
      if (!scheduledDate || !scheduledTime) {
        setError('Scheduled Match Time is required.');
        return;
      }

      // Per-match validation
      const perItemErrors: string[][] = items.map(() => []);
      let hasItemError = false;
      items.forEach((item, i) => {
        if (!item.homeTeam.trim()) {
          perItemErrors[i].push('Home Team is required');
          hasItemError = true;
        }
        if (!item.awayTeam.trim()) {
          perItemErrors[i].push('Away Team is required');
          hasItemError = true;
        }
        if (!item.league.trim()) {
          perItemErrors[i].push('League is required');
          hasItemError = true;
        }
        if (!item.kickoffTime.trim()) {
          perItemErrors[i].push('Kick-off Time is required');
          hasItemError = true;
        }
        if (!item.pick.trim()) {
          perItemErrors[i].push('Pick is required');
          hasItemError = true;
        }
      });
      if (hasItemError) {
        setError('Please complete all match fields before publishing.');
        setItemErrors(perItemErrors);
        return;
      }

      const scheduledAt = new Date(`${scheduledDate}T${scheduledTime}:00`).toISOString();

      await apiJson<Post>('/api/admin/predictions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          scheduledAt,
          bookingCode,
          visibility,
          planIds: (visibility === 'subscribers' || visibility === 'plan_specific') ? selectedPlanIds : [],
          items: items.map((item) => ({
            homeTeam: item.homeTeam,
            awayTeam: item.awayTeam,
            league: item.league,
            kickoffTime: item.kickoffTime ? new Date(`${scheduledDate}T${item.kickoffTime}:00`).toISOString() : undefined,
            pick: item.pick,
            odds: item.odds ? Number(item.odds) : undefined,
            analysis: item.analysis,
            prediction: item.pick,
          })),
        }),
      });

      setTitle('');
      setScheduledDate(new Date().toISOString().split('T')[0]);
      setScheduledTime('');
      setBookingCode('');
      setSelectedPlanIds([]);
      setItems([emptyItem()]);
      setItemErrors([]);
      setShowManualForm(false);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function publish(id: string) {
    await apiJson(`/api/admin/predictions/${id}/publish`, { method: 'POST' });
    load();
  }

  const totalPosts = posts.length;
  const publishedPosts = posts.filter((p) => p.status === 'published').length;
  const draftPosts = posts.filter((p) => p.status !== 'published').length;
  const postsWithImages = posts.filter((p) => p.media && p.media.length > 0).length;

  return (
    <div className="admin-dash-wrap">
      {/* Page Header */}
      <div className="admin-page-header">
        <div className="admin-page-eyebrow">Predictions &amp; Match Tips</div>
        <h1 className="admin-page-title">Predictions &amp; Match Tips</h1>
        <p className="admin-page-subtitle">Publish match slips, image predictions, booking codes, and scheduled betting insights for your subscribers.</p>
        <div className="admin-underline" />
      </div>

      {/* Primary Actions */}
      <div className="admin-actions-row">
        <Link
          href="/admin/predictions/archive"
          className="admin-action-secondary"
          style={{ textDecoration: 'none' }}
        >
          <div className="admin-action-left">
            <div className="admin-action-icon-box-gold">
              <Archive size={16} />
            </div>
            <div>
              <div style={{ display: 'block', fontWeight: 700, fontSize: 15 }}>Archive</div>
              <div style={{ display: 'block', fontSize: 12, opacity: 0.75, marginTop: 2 }}>Won / Lost predictions</div>
            </div>
          </div>
          <ChevronRight size={16} style={{ opacity: 0.6 }} />
        </Link>

        <Link
          href="/admin/predictions/csv"
          className="admin-action-secondary"
          style={{ textDecoration: 'none' }}
        >
          <div className="admin-action-left">
            <div className="admin-action-icon-box-gold">
              <Upload size={16} />
            </div>
            <div>
              <div style={{ display: 'block', fontWeight: 700, fontSize: 15 }}>Import CSV</div>
              <div style={{ display: 'block', fontSize: 12, opacity: 0.75, marginTop: 2 }}>Bulk upload tips</div>
            </div>
          </div>
          <ChevronRight size={16} style={{ opacity: 0.6 }} />
        </Link>

        {canManagePredictions && (
          <button
            type="button"
            onClick={() => setShowManualForm((s) => !s)}
            className="admin-action-primary"
          >
            <div className="admin-action-left">
              <div className="admin-action-icon-box-dark">
                {showManualForm ? <X size={16} /> : <Plus size={16} />}
              </div>
              <div>
                <div style={{ display: 'block', fontWeight: 700, fontSize: 15 }}>
                  {showManualForm ? 'Close Form' : 'New Tip Post'}
                </div>
                <div style={{ display: 'block', fontSize: 12, opacity: 0.8, marginTop: 2 }}>
                  {showManualForm ? 'Cancel editing' : 'Create manually'}
                </div>
              </div>
            </div>
            {!showManualForm && <ChevronRight size={16} style={{ opacity: 0.7 }} />}
          </button>
        )}
      </div>

      {/* Manual Compose Form */}
      {showManualForm && (
        <div className="admin-compose-card">
          <div className="admin-compose-header">
            <div className="admin-compose-header-icon">
              <Plus size={18} />
            </div>
            <div>
              <h2 className="admin-compose-title">Compose Matchday Prediction Post</h2>
              <p className="admin-compose-subtitle">Create a new prediction with match picks.</p>
            </div>
          </div>

          <form onSubmit={createPost} className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-4">
                <div className="admin-form-group">
                  <label htmlFor="title" className="admin-form-label">Post Title</label>
                  <p className="text-[10px] text-[#85a694] mt-1">
                    This is the name for the whole post. Not a single match.
                  </p>
                  <input
                    id="title"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Friday Night Accumulator"
                    className="admin-input"
                  />
                </div>

                <div className="admin-form-group">
                  <label htmlFor="scheduledDate" className="admin-form-label">
                    Scheduled Match Time
                  </label>
                  <p className="text-[10px] text-[#85a694] mt-1">
                    When should this post go live for subscribers?
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      id="scheduledDate"
                      type="date"
                      required
                      value={scheduledDate}
                      onChange={(e) => setScheduledDate(e.target.value)}
                      className="admin-input"
                    />
                    <select
                      id="scheduledTime"
                      required
                      value={scheduledTime}
                      onChange={(e) => setScheduledTime(e.target.value)}
                      className="admin-select"
                    >
                      <option value="" disabled>
                        Select match time
                      </option>
                      {TIME_OPTIONS.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="admin-form-group">
                  <label htmlFor="bookingCode" className="admin-form-label">
                    Betting Booking Code
                  </label>
                  <p className="text-[10px] text-[#85a694] mt-1">
                    Optional. Booking code from bookmaker.
                  </p>
                  <input
                    id="bookingCode"
                    value={bookingCode}
                    onChange={(e) => setBookingCode(e.target.value)}
                    placeholder="e.g. BK12345"
                    className="admin-input mono-text"
                    style={{ fontFamily: 'var(--font-mono)', textTransform: 'uppercase' }}
                  />
                </div>

                <div className="admin-form-group">
                  <label htmlFor="visibility" className="admin-form-label">
                    Subscriber Visibility
                  </label>
                  <select
                    id="visibility"
                    value={visibility}
                    onChange={(e) => handleVisibilityChange(e.target.value as any)}
                    className="admin-select"
                  >
                    <option value="subscribers">All Subscribers</option>
                    <option value="plan_specific">VIP Only</option>
                    <option value="free_window">Free Users</option>
                  </select>

                  {(visibility === 'subscribers' || visibility === 'plan_specific') && (
                    <div className="p-3 rounded-xl bg-[var(--pitch)] border border-[rgba(243,245,236,0.14)] space-y-2 mt-2">
                      <label className="text-xs text-[#85a694] font-semibold uppercase tracking-wider font-mono block">
                        {visibility === 'subscribers'
                          ? 'Visible To All Admin-Created Plans'
                          : 'Select Admin-Created Subscription Plans'}
                      </label>
                      {availablePlans.length === 0 ? (
                        <p className="text-xs text-[#9fb3a6] italic">
                          No subscription plans created by admin yet. Create plans in the Membership Plans section.
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 gap-2">
                          {availablePlans.map((plan) => (
                            <label key={plan.id} className="flex items-center gap-2 text-xs text-white bg-[#0f2b1d] p-2 rounded-lg border border-[rgba(243,245,236,0.1)] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selectedPlanIds.includes(plan.id)}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedPlanIds([...selectedPlanIds, plan.id]);
                                  } else {
                                    setSelectedPlanIds(selectedPlanIds.filter((id) => id !== plan.id));
                                  }
                                }}
                                className="rounded border-zinc-700 bg-zinc-900 text-[#f5b335] focus:ring-[#f5b335]"
                              />
                              <span className="font-medium">{plan.name}</span>
                              <span className="text-[10px] text-[#85a694] ml-auto">({plan.durationDays}d)</span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

            {/* Dynamic Match Items */}
            <div className="flex flex-col gap-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <label className="text-xs font-bold text-white uppercase" style={{ letterSpacing: '0.08em' }}>
                    Individual Match Predictions ({items.length})
                  </label>
                  <p className="text-[10px] text-[#85a694] mt-1">
                    Each match is ONE fixture. Add one block per match.
                  </p>
                </div>
              </div>

              {items.map((item, i) => (
                <div
                  key={i}
                  className="admin-match-item border border-[rgba(243,245,236,0.1)] rounded-xl p-3 mb-2 bg-[#0b1c17]/40"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-2">
                    <div className="admin-form-group">
                      <label className="admin-form-label">Home Team</label>
                      <input
                        placeholder="e.g. Arsenal"
                        value={item.homeTeam}
                        onChange={(e) =>
                          setItems(items.map((it, idx) => (idx === i ? { ...it, homeTeam: e.target.value } : it)))
                        }
                        className="admin-input"
                      />
                      {itemErrors[i]?.includes('Home Team is required') && (
                        <p className="text-[10px] text-red-400 mt-1">Home Team is required</p>
                      )}
                    </div>
                    <div className="admin-form-group">
                      <label className="admin-form-label">Away Team</label>
                      <input
                        placeholder="e.g. Chelsea"
                        value={item.awayTeam}
                        onChange={(e) =>
                          setItems(items.map((it, idx) => (idx === i ? { ...it, awayTeam: e.target.value } : it)))
                        }
                        className="admin-input"
                      />
                      {itemErrors[i]?.includes('Away Team is required') && (
                        <p className="text-[10px] text-red-400 mt-1">Away Team is required</p>
                      )}
                    </div>
                    <div className="admin-form-group">
                      <label className="admin-form-label">League</label>
                      <select
                        value={item.league}
                        onChange={(e) =>
                          setItems(items.map((it, idx) => (idx === i ? { ...it, league: e.target.value } : it)))
                        }
                        className="admin-select"
                      >
                        <option value="" disabled>
                          Select League
                        </option>
                        {LEAGUE_OPTIONS.map((l) => (
                          <option key={l} value={l}>{l}</option>
                        ))}
                      </select>
                      {itemErrors[i]?.includes('League is required') && (
                        <p className="text-[10px] text-red-400 mt-1">League is required</p>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-2">
                    <div className="admin-form-group">
                      <label className="admin-form-label">Kick-off Time</label>
                      <input
                        type="time"
                        placeholder="e.g. 20:45"
                        value={item.kickoffTime}
                        onChange={(e) =>
                          setItems(items.map((it, idx) => (idx === i ? { ...it, kickoffTime: e.target.value } : it)))
                        }
                        className="admin-input"
                      />
                      <p className="text-[10px] text-[#85a694] mt-1">
                        Kick-off time for THIS match, not the post time.
                      </p>
                      {itemErrors[i]?.includes('Kick-off Time is required') && (
                        <p className="text-[10px] text-red-400 mt-1">Kick-off Time is required</p>
                      )}
                    </div>
                    <div className="admin-form-group">
                      <label className="admin-form-label">Pick</label>
                      <input
                        placeholder="e.g. Over 2.5 Goals @ 1.85"
                        value={item.pick}
                        onChange={(e) =>
                          setItems(items.map((it, idx) => (idx === i ? { ...it, pick: e.target.value } : it)))
                        }
                        className="admin-input"
                      />
                      {itemErrors[i]?.includes('Pick is required') && (
                        <p className="text-[10px] text-red-400 mt-1">Pick is required</p>
                      )}
                    </div>
                    <div className="admin-form-group">
                      <label className="admin-form-label">Odds (Optional)</label>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="e.g. 1.85"
                        value={item.odds}
                        onChange={(e) =>
                          setItems(items.map((it, idx) => (idx === i ? { ...it, odds: e.target.value } : it)))
                        }
                        className="admin-input"
                      />
                    </div>
                  </div>
                  <div className="admin-form-group">
                    <label className="admin-form-label">Analysis (Optional)</label>
                    <textarea
                      placeholder="e.g. Arsenal have scored in last 8 home games..."
                      value={item.analysis}
                      onChange={(e) =>
                        setItems(items.map((it, idx) => (idx === i ? { ...it, analysis: e.target.value } : it)))
                      }
                      rows={3}
                      className="admin-input"
                    />
                  </div>
                  <div className="flex justify-end mt-2">
                    {items.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm('Remove this match?')) {
                            setItems(items.filter((_, idx) => idx !== i));
                          }
                        }}
                        className="text-xs text-red-400 border border-red-500/40 hover:bg-red-500/10 cursor-pointer font-semibold inline-flex items-center gap-1 px-2 py-1 rounded"
                      >
                        <Trash2 size={12} />
                        Remove Match
                      </button>
                    )}
                  </div>
                </div>
              ))}

              <button
                type="button"
                onClick={() => setItems([...items, emptyItem()])}
                className="text-xs text-[#f5b335] border border-[#f5b335]/30 hover:bg-[#f5b335]/10 cursor-pointer font-semibold inline-flex items-center gap-1 px-3 py-1.5 rounded"
              >
                <Plus size={12} />
                + Add Another Match
              </button>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-xs flex items-center gap-2">
                <ShieldAlert size={16} className="shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="btn btn-primary py-2.5 px-5 text-sm font-semibold flex items-center justify-center gap-2"
                style={{ opacity: saving ? 0.7 : 1 }}
              >
                {saving ? 'Saving Post…' : 'Save as Draft'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowManualForm(false);
                }}
                className="btn btn-ghost py-2.5 px-4 text-sm border border-[rgba(243,245,236,0.14)] text-[#85a694]"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}


      {/* Feed Archive Card */}
      <div className="admin-compose-card">
        <div className="admin-card-header">
          <div>
            <h2 className="admin-card-title">Feed Archive ({posts.length})</h2>
            <p className="admin-card-subtitle">Live Tips Repository &amp; Published Slips</p>
          </div>
        </div>

        {loading ? (
          <div className="admin-loading animate-pulse">Loading match posts…</div>
        ) : posts.length === 0 ? (
          <EmptyState />
        ) : (
          <div className="flex flex-col gap-3">
            {posts.map((p) => (
              <div
                key={p.id}
                className="admin-post-card group"
              >
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className="admin-post-card-title group-hover:text-[#f5b335]">{p.title}</span>

                    <span
                      className={`admin-tag ${p.status === 'published' ? 'admin-tag-success' : 'admin-tag-warning'}`}
                    >
                      {p.status}
                    </span>

                    {p.media && p.media.length > 0 && (
                      <span className="admin-tag admin-tag-purple">
                        <ImageIcon size={11} />
                        <span>{p.media.length} slip image{p.media.length > 1 ? 's' : ''}</span>
                      </span>
                    )}

                    <span className="admin-tag-mono">
                      {p.visibility === 'subscribers'
                        ? p.planIds && p.planIds.length > 0
                          ? `Plans: ${p.planIds.map((id) => availablePlans.find((ap) => ap.id === id)?.name || id).join(', ')}`
                          : 'All Active Subscribers'
                        : p.visibility === 'plan_specific'
                          ? p.planIds && p.planIds.length > 0
                            ? `Plans: ${p.planIds.map((id) => availablePlans.find((ap) => ap.id === id)?.name || id).join(', ')}`
                            : 'VIP Plan Only'
                          : 'Free Window'}
                    </span>
                  </div>

                  <div className="admin-post-card-meta">
                    <span className="inline-flex items-center gap-1.5">
                      <Calendar size={13} style={{ color: '#f5b335' }} />
                      {new Date(p.scheduledAt).toLocaleString()}
                    </span>
                    <span style={{ color: '#9fb3a6' }}>•</span>
                    <span style={{ color: '#f5b335', fontWeight: 700 }}>Booking Code: {p.bookingCode}</span>
                    {p.items && p.items.length > 0 && (
                      <>
                        <span style={{ color: '#9fb3a6' }}>•</span>
                        <span>{p.items.length} match pick{p.items.length > 1 ? 's' : ''}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="admin-post-card-actions">
                  <Link
                    href={`/admin/predictions/${p.id}`}
                    className="admin-back-btn"
                    style={{ padding: '8px 12px', fontSize: 12 }}
                  >
                    <Edit size={13} />
                    <span>Edit Post &amp; Slip</span>
                  </Link>
                  <Link
                    href={`/admin/predictions/${p.id}`}
                    className="btn btn-primary"
                    style={{ padding: '8px 14px', fontSize: 12 }}
                  >
                    <ImageIcon size={13} />
                    <span>Upload Slip Images</span>
                  </Link>
                  {p.status !== 'published' && canManagePredictions && (
                    <button
                      onClick={() => publish(p.id)}
                      className="btn btn-primary"
                      style={{ padding: '8px 14px', fontSize: 12 }}
                    >
                      <CheckCircle2 size={13} />
                      <span>Publish</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Lightbox Modal */}
      {previewImageUrl && (
        <div className="admin-lightbox">
          <div style={{ position: 'relative', maxWidth: 1024, width: '100%', maxHeight: '90vh', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <button
              onClick={() => setPreviewImageUrl(null)}
              style={{ position: 'absolute', top: -40, right: 0, padding: 8, color: 'rgba(255,255,255,0.8)', background: 'transparent', border: 'none', cursor: 'pointer' }}
            >
              <X size={24} />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={previewImageUrl}
              alt="Prediction slip full view"
              className="admin-lightbox-img"
            />
          </div>
        </div>
      )}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="admin-empty-state">
      <div className="admin-empty-state-icon" style={{ width: 64, height: 64 }}>
        <svg width="64" height="64" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="25" y="20" width="50" height="68" rx="8" stroke="#10b981" strokeWidth="2.5" fill="#0c2317" />
          <path d="M40 20V15C40 13.3431 41.3431 12 43 12H57C58.6569 12 60 13.3431 60 15V20" stroke="#10b981" strokeWidth="2.5" />
          <path d="M36 36L46 46M46 36L36 46" stroke="#10b981" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="62" cy="58" r="5" stroke="#10b981" strokeWidth="2.5" />
          <path d="M38 60L46 54" stroke="#10b981" strokeWidth="2" strokeDasharray="2 2" />
          <circle cx="68" cy="72" r="14" fill="#081910" stroke="#10b981" strokeWidth="2.5" />
          <circle cx="68" cy="72" r="5" fill="#10b981" />
        </svg>
      </div>

      <div style={{ maxWidth: 420, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <p className="admin-empty-state-title">No match predictions found in this category.</p>
        <p className="admin-empty-state-desc">Click &quot;New Tip Post&quot; or &quot;Import CSV&quot; to publish your match predictions.</p>
      </div>
    </div>
  );
}
