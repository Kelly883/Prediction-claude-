'use client';

import { useState, useEffect } from 'react';
import Image from 'next/image';
import { Calendar, ChevronRight, Trophy } from 'lucide-react';
import { utcDayBounds } from '@/lib/predictions/daily';

type FixtureItem = {
  id?: string;
  match?: string;
  homeTeam?: string | null;
  awayTeam?: string | null;
  league?: string | null;
  kickoffTime?: string | null;
  matchDateTime?: string | null;
  prediction?: string;
};

type Fixture = {
  id: string;
  title?: string;
  scheduledAt?: string;
  status?: string;
  matchCount?: number;
  items?: FixtureItem[];
  league?: string | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
  homeTeamLogo?: string | null;
  awayTeamLogo?: string | null;
  prediction?: {
    market?: string;
    selection?: string;
    odds?: number;
    confidence?: number;
  };
  result?: 'won' | 'lost' | 'pending';
};

type FixtureCardProps = {
  fixture: Fixture;
  isEntitled: boolean;
};

function formatDateTime(value?: string): { time: string; date: string; isoDate: string } {
  if (!value) return { time: '', date: '', isoDate: '' };
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return { time: '', date: '', isoDate: '' };
  return {
    time: parsed.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }),
    date: parsed.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }),
    isoDate: parsed.toISOString().split('T')[0],
  };
}

/**
 * Dedupe fixtures by id, preserving first-seen order. The public endpoint
 * returns distinct posts, but a defensive client-side dedupe guarantees the
 * section never renders the same fixture twice (e.g. from a stale cache).
 */
function dedupeById(fixtures: Fixture[]): Fixture[] {
  const seen = new Set<string>();
  const out: Fixture[] = [];
  for (const fixture of fixtures) {
    if (!fixture.id || seen.has(fixture.id)) continue;
    seen.add(fixture.id);
    out.push(fixture);
  }
  return out;
}

/** True when a fixture has at least one item whose kickoff falls within the UTC day bounds [start, end). */
function occursOnUtcDay(fixture: Fixture, bounds: { start: Date; end: Date }): boolean {
  const items = Array.isArray(fixture.items) ? fixture.items : [];
  return items.some((item) => {
    const value = item.kickoffTime ?? item.matchDateTime;
    if (!value) return false;
    const t = new Date(value).getTime();
    return t >= bounds.start.getTime() && t < bounds.end.getTime();
  });
}

function StatusBadge({ time }: { time: string }) {
  return (
    <span style={{
      background: 'rgba(24, 201, 100, 0.12)',
      color: '#18C964',
      padding: '3px 10px',
      borderRadius: 999,
      fontSize: 12,
      fontWeight: 600,
      fontFamily: 'var(--font-mono), monospace',
      border: '1px solid rgba(24, 201, 100, 0.25)',
    }}>
      {time}
    </span>
  );
}

function ResultBadge({ result }: { result?: 'won' | 'lost' | 'pending' }) {
  if (!result || result === 'pending') return null;
  if (result === 'won') {
    return (
      <span style={{
        background: 'rgba(24, 201, 100, 0.12)',
        color: '#18C964',
        padding: '2px 8px',
        borderRadius: 999,
        fontSize: 11,
        fontWeight: 700,
        fontFamily: 'var(--font-mono), monospace',
        border: '1px solid rgba(24, 201, 100, 0.25)',
      }}>
        WON
      </span>
    );
  }
  return (
    <span style={{
      background: 'rgba(239, 68, 68, 0.12)',
      color: '#EF4444',
      padding: '2px 8px',
      borderRadius: 999,
      fontSize: 11,
      fontWeight: 700,
      fontFamily: 'var(--font-mono), monospace',
      border: '1px solid rgba(239, 68, 68, 0.25)',
    }}>
      LOST
    </span>
  );
}

function TeamLogo({ logo, name, fallbackInitials }: { logo?: string; name?: string; fallbackInitials: string }) {
  if (logo) {
    return (
      <Image
        src={logo}
        alt={name ?? ''}
        width={40}
        height={40}
        style={{ borderRadius: '50%', flexShrink: 0, objectFit: 'cover' }}
      />
    );
  }
  return (
    <div style={{
      width: 40,
      height: 40,
      borderRadius: '50%',
      background: 'linear-gradient(135deg, rgba(24, 201, 100, 0.25), rgba(10, 33, 22, 0.9))',
      border: '1px solid rgba(24, 201, 100, 0.3)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
      fontSize: 13,
      fontWeight: 700,
      color: '#18C964',
      fontFamily: 'var(--font-display), sans-serif',
      letterSpacing: '0.02em',
    }}>
      {fallbackInitials}
    </div>
  );
}

function getTeamInitials(name?: string): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function CompetitionLogo({ logo, name }: { logo?: string; name?: string }) {
  if (logo) return <Image src={logo} alt={name ?? ''} width={24} height={24} style={{ borderRadius: 4, flexShrink: 0 }} />;
  return (
    <div style={{
      width: 24,
      height: 24,
      borderRadius: 4,
      background: 'rgba(24, 201, 100, 0.15)',
      border: '1px solid rgba(24, 201, 100, 0.25)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    }}>
      <Trophy size={12} style={{ color: '#18C964' }} />
    </div>
  );
}

function parseMatchString(match: string): { home: string; away: string } | null {
  const separators = [' vs ', ' VS ', ' - ', ' – '];
  for (const sep of separators) {
    const idx = match.indexOf(sep);
    if (idx > 0) {
      return { home: match.slice(0, idx).trim(), away: match.slice(idx + sep.length).trim() };
    }
  }
  return null;
}

/** Single match card: home team left, away team right, own kick-off time badge. */
function MatchCard({ item, isEntitled }: { item: FixtureItem; isEntitled: boolean }) {
  const kickoff = formatDateTime((item.kickoffTime ?? item.matchDateTime) || undefined);
  const timeText = item.kickoffTime ? kickoff.time : 'TBD';
  const parsed = parseMatchString(typeof item.match === 'string' ? item.match.trim() : '');
  const homeTeamName = typeof item.homeTeam === 'string' && item.homeTeam ? item.homeTeam : (parsed?.home || '');
  const awayTeamName = typeof item.awayTeam === 'string' && item.awayTeam ? item.awayTeam : (parsed?.away || '');
  const homeTeamLogo: string | undefined = undefined;
  const awayTeamLogo: string | undefined = undefined;
  const leagueName = typeof item.league === 'string' && item.league ? item.league : '';
  const homeInitials = getTeamInitials(homeTeamName);
  const awayInitials = getTeamInitials(awayTeamName);

  return (
    <div style={{
      background: '#0B1C17',
      border: '1px solid rgba(255,255,255,0.06)',
      borderRadius: 12,
      padding: '14px 16px',
      display: 'flex',
      flexDirection: 'column',
      gap: 10,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
          <CompetitionLogo logo={undefined} name={leagueName} />
          <span style={{
            fontSize: 11,
            fontWeight: 600,
            color: '#9CA3AF',
            textTransform: 'uppercase',
            letterSpacing: '0.08em',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            fontFamily: 'var(--font-mono), monospace',
          }}>
            {leagueName || 'Matchday'}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <StatusBadge time={timeText} />
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '4px 0' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', flex: 1, minWidth: 0, gap: 2 }}>
          <TeamLogo logo={homeTeamLogo} name={homeTeamName} fallbackInitials={homeInitials} />
          <span style={{
            fontSize: 14,
            fontWeight: 600,
            color: '#FFFFFF',
            textAlign: 'right',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            maxWidth: '100%',
          }}>
            {homeTeamName || 'Home Team'}
          </span>
        </div>

        <div style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          padding: '0 8px',
          minWidth: 44,
        }}>
          <span style={{
            fontSize: 11,
            fontWeight: 700,
            color: '#18C964',
            fontFamily: 'var(--font-mono), monospace',
            letterSpacing: '0.05em',
            background: 'rgba(24, 201, 100, 0.12)',
            padding: '2px 8px',
            borderRadius: 999,
            border: '1px solid rgba(24, 201, 100, 0.25)',
          }}>
            VS
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', flex: 1, minWidth: 0, gap: 2 }}>
          <TeamLogo logo={awayTeamLogo} name={awayTeamName} fallbackInitials={awayInitials} />
          <span style={{
            fontSize: 14,
            fontWeight: 600,
            color: '#FFFFFF',
            textAlign: 'left',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            maxWidth: '100%',
          }}>
            {awayTeamName || 'Away Team'}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Backwards-compatible single-fixture card used by tests. Renders the fixture's
 *  primary match data as one card with its own kick-off time. */
export function FixtureCard({ fixture, isEntitled }: FixtureCardProps) {
  const items = Array.isArray(fixture.items) ? fixture.items : [];
  const primary = items[0];
  const kickoffValue = (fixture.scheduledAt || primary?.kickoffTime || primary?.matchDateTime || undefined);
  const kickoff = formatDateTime(kickoffValue);
  const timeText = kickoffValue ? kickoff.time : 'TBD';
  const parsed = parseMatchString(typeof fixture.title === 'string' ? fixture.title.trim() : '');
  const homeTeamName = typeof fixture.homeTeam === 'string' && fixture.homeTeam ? fixture.homeTeam : (parsed?.home || '');
  const awayTeamName = typeof fixture.awayTeam === 'string' && fixture.awayTeam ? fixture.awayTeam : (parsed?.away || '');
  const homeTeamLogo = fixture.homeTeamLogo ?? undefined;
  const awayTeamLogo = fixture.awayTeamLogo ?? undefined;
  const leagueName = typeof fixture.league === 'string' && fixture.league ? fixture.league : '';
  const homeInitials = getTeamInitials(homeTeamName);
  const awayInitials = getTeamInitials(awayTeamName);

  return (
    <div style={{
      background: '#0B1C17',
      border: '1px solid rgba(255,255,255,0.06)',
      borderRadius: 12,
      padding: '14px 16px',
      display: 'flex',
      flexDirection: 'column',
      gap: 10,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
          <CompetitionLogo logo={undefined} name={leagueName} />
          <span style={{
            fontSize: 11,
            fontWeight: 600,
            color: '#9CA3AF',
            textTransform: 'uppercase',
            letterSpacing: '0.08em',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            fontFamily: 'var(--font-mono), monospace',
          }}>
            {leagueName || 'Matchday'}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <StatusBadge time={timeText} />
          <ResultBadge result={fixture.result} />
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '4px 0' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', flex: 1, minWidth: 0, gap: 2 }}>
          <TeamLogo logo={homeTeamLogo} name={homeTeamName} fallbackInitials={homeInitials} />
          <span style={{
            fontSize: 14,
            fontWeight: 600,
            color: '#FFFFFF',
            textAlign: 'right',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            maxWidth: '100%',
          }}>
            {homeTeamName || 'Home Team'}
          </span>
        </div>

        <div style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          padding: '0 8px',
          minWidth: 44,
        }}>
          <span style={{
            fontSize: 11,
            fontWeight: 700,
            color: '#18C964',
            fontFamily: 'var(--font-mono), monospace',
            letterSpacing: '0.05em',
            background: 'rgba(24, 201, 100, 0.12)',
            padding: '2px 8px',
            borderRadius: 999,
            border: '1px solid rgba(24, 201, 100, 0.25)',
          }}>
            VS
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', flex: 1, minWidth: 0, gap: 2 }}>
          <TeamLogo logo={awayTeamLogo} name={awayTeamName} fallbackInitials={awayInitials} />
          <span style={{
            fontSize: 14,
            fontWeight: 600,
            color: '#FFFFFF',
            textAlign: 'left',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            maxWidth: '100%',
          }}>
            {awayTeamName || 'Away Team'}
          </span>
        </div>
      </div>

      {isEntitled && fixture.prediction && (
        <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
              <span style={{
                background: 'rgba(24, 201, 100, 0.12)',
                color: '#18C964',
                padding: '2px 8px',
                borderRadius: 999,
                fontSize: 10,
                fontWeight: 700,
                fontFamily: 'var(--font-mono), monospace',
                border: '1px solid rgba(24, 201, 100, 0.25)',
                letterSpacing: '0.05em',
              }}>
                PREDICTION
              </span>
            </div>
            <p style={{ fontSize: 13, fontWeight: 600, color: '#FFFFFF', margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {(fixture.prediction.market ?? '')}{(fixture.prediction.market && fixture.prediction.selection) ? ': ' : ''}{(fixture.prediction.selection ?? '')}
            </p>
            {fixture.prediction.odds != null && (
              <p style={{ fontSize: 11, color: '#9CA3AF', margin: '2px 0 0' }}>
                Odds {fixture.prediction.odds.toFixed(2)}
              </p>
            )}
          </div>
          <ChevronRight size={16} style={{ color: '#6B7280', flexShrink: 0 }} />
        </div>
      )}
    </div>
  );
}

export default function MatchdayPreview() {
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isEntitled, setIsEntitled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const fetchData = async () => {
      try {
        const [fixturesRes, entitledRes] = await Promise.all([
          fetch('/api/public/fixtures', { credentials: 'same-origin' }),
          fetch('/api/me', { credentials: 'same-origin' }),
        ]);
        if (!cancelled) {
          if (fixturesRes.ok) {
            const data = await fixturesRes.json();
            setFixtures(Array.isArray(data?.fixtures) ? data.fixtures : []);
          } else {
            setError('Failed to load fixtures');
          }
          if (entitledRes.ok) {
            const data = await entitledRes.json();
            setIsEntitled(data?.authenticated === true);
          }
        }
      } catch {
        if (!cancelled) setError('Failed to load fixtures');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    fetchData();
    return () => { cancelled = true; };
  }, []);

  if (loading) {
    return (
      <section style={{ padding: '64px 0', background: '#07110F' }}>
        <div className="container">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24, flexWrap: 'wrap', gap: 12 }}>
            <div>
              <p style={{ fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.18em', fontSize: 12, color: '#18C964', fontWeight: 600, margin: '0 0 8px' }}>
                Matchday Preview
              </p>
              <h2 style={{ fontSize: 'clamp(26px, 4vw, 36px)', lineHeight: 1.1, fontWeight: 800, color: '#FFFFFF', margin: 0 }}>
                Today's Fixtures
              </h2>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {[1, 2, 3].map((i) => (
              <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '14px 16px', background: '#0B1C17', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                    <div style={{ width: 24, height: 24, borderRadius: 4, background: 'rgba(255,255,255,0.06)', animation: 'pulse 1.5s ease-in-out infinite' }} />
                    <div style={{ height: 14, width: '40%', background: 'rgba(255,255,255,0.06)', borderRadius: 4, animation: 'pulse 1.5s ease-in-out infinite' }} />
                  </div>
                  <div style={{ width: 80, height: 24, background: 'rgba(255,255,255,0.06)', borderRadius: 999, animation: 'pulse 1.5s ease-in-out infinite' }} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '4px 0' }}>
                  <div style={{ width: 40, height: 40, borderRadius: '50%', background: 'rgba(255,255,255,0.06)', animation: 'pulse 1.5s ease-in-out infinite' }} />
                  <div style={{ width: 44, height: 24, background: 'rgba(255,255,255,0.06)', borderRadius: 999, animation: 'pulse 1.5s ease-in-out infinite' }} />
                  <div style={{ width: 40, height: 40, borderRadius: '50%', background: 'rgba(255,255,255,0.06)', animation: 'pulse 1.5s ease-in-out infinite' }} />
                </div>
                <div style={{ height: 12, width: '60%', background: 'rgba(255,255,255,0.06)', borderRadius: 4, animation: 'pulse 1.5s ease-in-out infinite' }} />
              </div>
            ))}
          </div>
        </div>
      </section>
    );
  }

  const bounds = utcDayBounds(new Date());
  const deduped = dedupeById(fixtures);
  const todaysFixtures = deduped.filter((fixture) => occursOnUtcDay(fixture, bounds));

  // Flatten every match (item) across all posts into its own card,
  // sorted by kick-off time earliest first. Matches without a kick-off
  // time sort to the end and display "TBD".
  const matchCards: FixtureItem[] = [];
  for (const fixture of todaysFixtures) {
    for (const item of fixture.items ?? []) {
      matchCards.push(item);
    }
  }

  matchCards.sort((a, b) => {
    const ta = a.kickoffTime ? new Date(a.kickoffTime).getTime() : Infinity;
    const tb = b.kickoffTime ? new Date(b.kickoffTime).getTime() : Infinity;
    return ta - tb;
  });

  const totalMatches = matchCards.length;
  const dateStr = bounds.start.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

  if (error || totalMatches === 0) {
    return (
      <section style={{ padding: '64px 0', background: '#07110F' }}>
        <div className="container" style={{ textAlign: 'center', maxWidth: 560, margin: '0 auto' }}>
          <p style={{ fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.18em', fontSize: 12, color: '#18C964', fontWeight: 600, margin: '0 0 12px' }}>
            Matchday Preview
          </p>
          <h2 style={{ fontSize: 'clamp(26px, 4vw, 36px)', lineHeight: 1.1, fontWeight: 800, color: '#FFFFFF', margin: '0 0 12px' }}>
            {error ? 'Unable to load fixtures' : 'No fixtures scheduled'}
          </h2>
          <p style={{ fontSize: 15, color: 'var(--chalk-muted)', lineHeight: 1.6, margin: 0 }}>
            {error ? 'Please try again later.' : 'Check back closer to matchday for predictions.'}
          </p>
        </div>
      </section>
    );
  }

  return (
    <section style={{ padding: '64px 0', background: '#07110F' }}>
      <div className="container">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 28, flexWrap: 'wrap', gap: 16 }}>
          <div>
            <p style={{ fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.18em', fontSize: 12, color: '#18C964', fontWeight: 600, margin: '0 0 8px' }}>
              Matchday Preview
            </p>
            <h2 style={{ fontSize: 'clamp(26px, 4vw, 36px)', lineHeight: 1.1, fontWeight: 800, color: '#FFFFFF', margin: 0 }}>
              Today's Fixtures
            </h2>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <time dateTime={bounds.start.toISOString().split('T')[0]} style={{
              fontSize: 13,
              color: '#9CA3AF',
              fontFamily: 'var(--font-mono), monospace',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              background: 'rgba(255,255,255,0.04)',
              padding: '6px 12px',
              borderRadius: 999,
              border: '1px solid rgba(255,255,255,0.06)',
            }}>
              <Calendar size={13} style={{ color: '#6B7280' }} />
              {dateStr}
            </time>
            <span style={{
              fontSize: 12,
              fontWeight: 600,
              color: '#18C964',
              fontFamily: 'var(--font-mono), monospace',
              background: 'rgba(24, 201, 100, 0.12)',
              padding: '4px 12px',
              borderRadius: 999,
              border: '1px solid rgba(24, 201, 100, 0.25)',
            }}>
              {totalMatches} match{totalMatches !== 1 ? 'es' : ''} today
            </span>
          </div>
        </div>

        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
          {matchCards.map((item, index) => (
            <div key={item.id ?? index} style={{ animation: 'fadeIn 0.4s ease-out' }}>
              <MatchCard item={item} isEntitled={isEntitled} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

