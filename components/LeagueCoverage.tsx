'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';

type LeagueFilter = 'all' | 'domestic' | 'european';

type LeagueItem = {
  id: string;
  code: string;
  name: string;
  region: string;
  cadence: string;
  description: string;
  href: string;
  logo: string;
  category: 'domestic' | 'european';
  featured?: boolean;
};

const FEATURED_LEAGUES: LeagueItem[] = [
  {
    id: 'champions-league',
    code: 'CL',
    name: 'UEFA Champions League',
    region: 'Europe',
    cadence: 'League Phase & Knockouts',
    description:
      'Midweek European heavyweight fixtures from the opening league-phase matchdays through the final.',
    href: '/leagues/champions-league',
    logo: '/images/leagues/CL.png',
    category: 'european',
    featured: true,
  },
  {
    id: 'premier-league',
    code: 'PL',
    name: 'Premier League',
    region: 'England',
    cadence: 'Matchweeks 1–38',
    description:
      'Weekend and midweek English top-flight fixtures with full match previews and booking codes.',
    href: '/leagues/premier-league',
    logo: '/images/leagues/PL.png',
    category: 'domestic',
  },
  {
    id: 'la-liga',
    code: 'PD',
    name: 'La Liga',
    region: 'Spain',
    cadence: 'Matchweeks 1–38',
    description:
      'Spanish Primera División coverage across title contenders, derbies, and goal markets.',
    href: '/leagues/la-liga',
    logo: '/images/leagues/PD.png',
    category: 'domestic',
  },
  {
    id: 'serie-a',
    code: 'SA',
    name: 'Serie A',
    region: 'Italy',
    cadence: 'Matchweeks 1–38',
    description:
      'Italian top-flight fixtures backed by defensive form metrics and expected-goals splits.',
    href: '/leagues/serie-a',
    logo: '/images/leagues/SA.png',
    category: 'domestic',
  },
  {
    id: 'bundesliga',
    code: 'BL1',
    name: 'Bundesliga',
    region: 'Germany',
    cadence: 'Matchweeks 1–34',
    description:
      'German top-flight matchdays covering high-tempo fixtures, BTTS, and total-goals lines.',
    href: '/leagues/bundesliga',
    logo: '/images/leagues/BL1.png',
    category: 'domestic',
  },
];

const ADDITIONAL_COMPETITIONS = [
  'Europa League',
  'Europa Conference League',
  'Ligue 1',
  'Eredivisie',
  'Primeira Liga',
  'EFL Championship',
  'Copa Libertadores',
  'Brazil Serie A',
  'MLS',
];

export default function LeagueCoverage() {
  const [filter, setFilter] = useState<LeagueFilter>('all');

  const visibleLeagues =
    filter === 'all'
      ? FEATURED_LEAGUES
      : FEATURED_LEAGUES.filter((league) => league.category === filter);

  const isSingleCard = visibleLeagues.length === 1;
  const isTwoCol = filter === 'domestic';

  return (
    <section className="league-coverage-section" aria-labelledby="league-coverage-heading">
      <div className="container">
        <div className="league-coverage-header">
          <div>
            <p className="eyebrow" style={{ margin: '0 0 10px' }}>
              League coverage
            </p>
            <h2
              id="league-coverage-heading"
              className="display"
              style={{
                fontSize: 'clamp(28px, 4vw, 38px)',
                color: '#FFFFFF',
                textWrap: 'balance',
                maxWidth: 560,
              }}
            >
              Football coverage that matters.
            </h2>
            <p
              style={{
                fontSize: 15,
                color: 'var(--chalk-muted)',
                lineHeight: 1.6,
                margin: '12px 0 0',
                maxWidth: 540,
              }}
            >
              Structured matchday analysis across Europe’s top domestic leagues and continental knockout tournaments. Coverage depends on your subscription plan.
            </p>
          </div>

          <div className="league-coverage-filters" role="group" aria-label="Filter competitions">
            <button
              type="button"
              onClick={() => setFilter('all')}
              aria-pressed={filter === 'all'}
              className={`league-coverage-filter-btn${filter === 'all' ? ' is-active' : ''}`}
            >
              All leagues
            </button>
            <button
              type="button"
              onClick={() => setFilter('domestic')}
              aria-pressed={filter === 'domestic'}
              className={`league-coverage-filter-btn${filter === 'domestic' ? ' is-active' : ''}`}
            >
              Domestic
            </button>
            <button
              type="button"
              onClick={() => setFilter('european')}
              aria-pressed={filter === 'european'}
              className={`league-coverage-filter-btn${filter === 'european' ? ' is-active' : ''}`}
            >
              European
            </button>
          </div>
        </div>

        <div className={`league-coverage-grid${isSingleCard ? ' is-single' : ''}${isTwoCol ? ' is-two-col' : ''}`}>
          {visibleLeagues.map((league) => (
            <Link
              key={league.id}
              href={league.href}
              className={`league-coverage-card${league.featured && filter === 'all' ? ' league-coverage-card--featured' : ''}`}
            >
              <div>
                <div className="league-coverage-card-top">
                  <div className="league-coverage-emblem">
                    <img
                      src={league.logo}
                      alt={`${league.name} logo`}
                      width={40}
                      height={40}
                      className="league-coverage-logo"
                      loading="lazy"
                      decoding="async"
                    />
                  </div>
                  <span className="league-coverage-code">{league.code}</span>
                </div>

                <div style={{ marginTop: 18 }}>
                  <h3 className="league-coverage-title">{league.name}</h3>
                  <div className="league-coverage-meta">
                    <span>{league.region}</span>
                    <span aria-hidden="true">·</span>
                    <span>{league.cadence}</span>
                  </div>
                  <p className="league-coverage-desc">{league.description}</p>
                </div>
              </div>

              <div className="league-coverage-footer">
                <span>View league predictions</span>
                <ArrowRight size={16} className="league-coverage-arrow" aria-hidden="true" />
              </div>
            </Link>
          ))}
        </div>

        <div className="league-coverage-more">
          <div className="league-coverage-more-list">
            <span style={{ color: '#FFFFFF', fontWeight: 600 }}>Also tracked:</span>
            {ADDITIONAL_COMPETITIONS.map((comp, index) => (
              <span key={comp}>
                {comp}
                {index < ADDITIONAL_COMPETITIONS.length - 1 ? ' ·' : ''}
              </span>
            ))}
          </div>

          <Link href="/football-predictions" className="league-coverage-more-link">
            <span>Browse all predictions</span>
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </section>
  );
}
