// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
// @ts-expect-error -- react-dom/client ships no bundled type declarations and
// @types/react-dom is not a project dependency.
import { createRoot, type Root } from 'react-dom/client';
import MatchdayPreview, { FixtureCard } from '@/components/MatchdayPreview';

// next/link and next/image pull in the Next.js runtime; replace them with plain
// elements so the component can render in isolation.
vi.mock('next/link', async () => {
  const R = await import('react');
  return { default: ({ children, ...rest }: any) => R.createElement('a', rest, children) };
});

vi.mock('next/image', async () => {
  const R = await import('react');
  return { default: ({ src, alt, ...rest }: any) => R.createElement('img', { src, alt, ...rest }) };
});

// "Today" is pinned to 2026-11-28 (UTC) so date-boundary behaviour is
// deterministic regardless of when the suite runs.
const NOW = new Date('2026-11-28T12:00:00.000Z');

// The exact shape returned by GET /api/public/fixtures.
const actualFixture = {
  id: 'post-1',
  title: 'Arsenal vs Chelsea',
  scheduledAt: '2026-11-28T15:00:00.000Z',
  status: 'published',
  matchCount: 1,
  homeTeam: 'Arsenal',
  awayTeam: 'Chelsea',
  items: [{ id: 'item-1', match: 'Arsenal vs Chelsea', matchDateTime: '2026-11-28T15:00:00.000Z' }],
};

const yesterdayFixture = {
  ...actualFixture,
  id: 'post-yesterday',
  title: 'Millwall vs Burnley',
  scheduledAt: '2026-11-27T20:00:00.000Z',
  homeTeam: 'Millwall',
  awayTeam: 'Burnley',
  items: [{ id: 'item-y', match: 'Millwall vs Burnley', matchDateTime: '2026-11-27T20:00:00.000Z' }],
};

const midnightBoundaryFixture = {
  ...actualFixture,
  id: 'post-boundary',
  title: 'Málaga vs Athletic Club',
  scheduledAt: '2026-11-29T00:00:00.000Z',
  homeTeam: 'Málaga',
  awayTeam: 'Athletic Club',
  items: [{ id: 'item-b', match: 'Málaga vs Athletic Club', matchDateTime: '2026-11-29T00:00:00.000Z' }],
};

type Mounted = { container: HTMLDivElement; unmount: () => void };

function mount(element: React.ReactElement): Mounted {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

// Render + flush the effect's async fetch/state updates.
async function mountAsync(element: React.ReactElement): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function mockFetch(fixtures: unknown[], opts: { meAuthenticated?: boolean } = {}) {
  return vi.fn(async (input: any) => {
    const url = typeof input === 'string' ? input : input?.url ?? '';
    if (url.includes('/api/public/fixtures')) {
      return { ok: true, json: async () => ({ fixtures }) } as any;
    }
    if (url.includes('/api/me')) {
      return opts.meAuthenticated
        ? ({ ok: true, json: async () => ({ authenticated: true }) } as any)
        : ({ ok: false, json: async () => ({}) } as any);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).fetch = mockFetch([]);
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('MatchdayPreview (real /api/public/fixtures shape)', () => {
  it('renders the actual API response structure without throwing', async () => {
    (globalThis as any).fetch = mockFetch([actualFixture]);
    const view = await mountAsync(<MatchdayPreview />);
    // New design renders home/away teams separately with VS separator
    expect(view.container.textContent).toContain('Arsenal');
    expect(view.container.textContent).toContain('Chelsea');
    expect(view.container.textContent).toContain('VS');
    expect(view.container.textContent).toContain("Today's Fixtures");
    view.unmount();
  });

  it('renders the existing empty state for an empty fixture array', async () => {
    (globalThis as any).fetch = mockFetch([]);
    const view = await mountAsync(<MatchdayPreview />);
    expect(view.container.textContent).toContain('No fixtures scheduled');
    view.unmount();
  });

  it('does not crash when /api/me returns 401 (logged-out visitor)', async () => {
    (globalThis as any).fetch = mockFetch([actualFixture], { meAuthenticated: false });
    const view = await mountAsync(<MatchdayPreview />);
    expect(view.container.textContent).toContain('Arsenal');
    expect(view.container.textContent).toContain('Chelsea');
    expect(view.container.textContent).toContain('VS');
    view.unmount();
  });

  it('derives the match count from the fixtures actually displayed (not from per-post item counts)', async () => {
    const four = [
      { ...actualFixture, id: 'post-a', homeTeam: 'Team A', awayTeam: 'Team B', title: 'Team A vs Team B' },
      { ...actualFixture, id: 'post-b', homeTeam: 'Team C', awayTeam: 'Team D', title: 'Team C vs Team D' },
      { ...actualFixture, id: 'post-c', homeTeam: 'Team E', awayTeam: 'Team F', title: 'Team E vs Team F' },
      { ...actualFixture, id: 'post-d', homeTeam: 'Team G', awayTeam: 'Team H', title: 'Team G vs Team H' },
    ];
    (globalThis as any).fetch = mockFetch(four);
    const view = await mountAsync(<MatchdayPreview />);
    expect(view.container.textContent).toContain('4 matches today');
    view.unmount();
  });

  it('does not double the count when a fixture has multiple prediction items', async () => {
    const multiItem = { ...actualFixture, id: 'post-multi', matchCount: 4, items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] };
    (globalThis as any).fetch = mockFetch([multiItem]);
    const view = await mountAsync(<MatchdayPreview />);
    expect(view.container.textContent).toContain('1 match today');
    view.unmount();
  });

  it('prevents duplicate fixtures from being rendered more than once', async () => {
    (globalThis as any).fetch = mockFetch([actualFixture, actualFixture]);
    const view = await mountAsync(<MatchdayPreview />);
    const links = view.container.querySelectorAll('a');
    expect(links.length).toBe(1);
    expect(links[0].getAttribute('href')).toBe('/predictions/post-1');
    expect(view.container.textContent).toContain('1 match today');
    view.unmount();
  });

  it('excludes fixtures from other dates (UTC day boundary, start inclusive, end exclusive)', async () => {
    (globalThis as any).fetch = mockFetch([yesterdayFixture, actualFixture, midnightBoundaryFixture]);
    const view = await mountAsync(<MatchdayPreview />);
    expect(view.container.textContent).toContain('Arsenal');
    expect(view.container.textContent).toContain('Chelsea');
    expect(view.container.textContent).not.toContain('Millwall');
    expect(view.container.textContent).not.toContain('Burnley');
    expect(view.container.textContent).not.toContain('Málaga');
    expect(view.container.textContent).not.toContain('Athletic Club');
    expect(view.container.textContent).toContain('1 match today');
    view.unmount();
  });

  it('selects the earliest kickoff fixture as the featured fixture', async () => {
    const second = { ...actualFixture, id: 'post-2', title: 'Birmingham vs Bolton', scheduledAt: '2026-11-28T17:00:00.000Z', homeTeam: 'Birmingham', awayTeam: 'Bolton' };
    // The API returns fixtures ordered by scheduledAt ascending; the first
    // record is therefore the next kickoff and is used as the featured fixture.
    (globalThis as any).fetch = mockFetch([actualFixture, second]);
    const view = await mountAsync(<MatchdayPreview />);
    const links = view.container.querySelectorAll('a');
    expect(links.length).toBe(2);
    expect(links[0].getAttribute('href')).toBe('/predictions/post-1');
    expect(view.container.textContent).toContain('Arsenal');
    expect(view.container.textContent).toContain('Chelsea');
    expect(view.container.textContent).toContain('Birmingham');
    expect(view.container.textContent).toContain('Bolton');
    view.unmount();
  });

  it('shows each fixture exactly once: featured fixture is not duplicated in the list', async () => {
    const second = { ...actualFixture, id: 'post-2', title: 'Birmingham vs Bolton', scheduledAt: '2026-11-28T17:00:00.000Z', homeTeam: 'Birmingham', awayTeam: 'Bolton' };
    const third = { ...actualFixture, id: 'post-3', title: 'Everton vs Leicester', scheduledAt: '2026-11-28T19:00:00.000Z', homeTeam: 'Everton', awayTeam: 'Leicester' };
    (globalThis as any).fetch = mockFetch([actualFixture, second, third]);
    const view = await mountAsync(<MatchdayPreview />);
    const links = view.container.querySelectorAll('a');
    expect(links.length).toBe(3);
    const hrefs = Array.from(links).map((link) => link.getAttribute('href'));
    expect(hrefs).toEqual(['/predictions/post-1', '/predictions/post-2', '/predictions/post-3']);
    // No id appears more than once across featured card and list.
    for (const href of hrefs) {
      expect(Array.from(links).filter((link) => link.getAttribute('href') === href).length).toBe(1);
    }
    view.unmount();
  });
});

describe('FixtureCard defensive rendering', () => {
  it('renders when league information is absent', () => {
    const view = mount(<FixtureCard fixture={actualFixture as any} isEntitled={false} />);
    expect(view.container.textContent).toContain('Arsenal');
    expect(view.container.textContent).toContain('Chelsea');
    expect(view.container.textContent).toContain('VS');
    view.unmount();
  });

  it('renders when home/away team information is absent', () => {
    const fixture = { ...actualFixture } as any;
    delete fixture.homeTeam;
    delete fixture.awayTeam;
    expect(() => {
      const view = mount(<FixtureCard fixture={fixture} isEntitled={false} />);
      view.unmount();
    }).not.toThrow();
  });

  it('renders a valid fixture with both team logos', () => {
    const fixture = {
      ...actualFixture,
      homeTeamLogo: 'https://example.com/logos/arsenal.png',
      awayTeamLogo: 'https://example.com/logos/chelsea.png',
    } as any;
    const view = mount(<FixtureCard fixture={fixture} isEntitled={false} />);
    const images = view.container.querySelectorAll('img');
    expect(images.length).toBe(2);
    expect(images[0].getAttribute('src')).toBe('https://example.com/logos/arsenal.png');
    expect(images[1].getAttribute('src')).toBe('https://example.com/logos/chelsea.png');
    expect(view.container.textContent).toContain('Arsenal');
    expect(view.container.textContent).toContain('Chelsea');
    view.unmount();
  });

  it('falls back to team initials when the home team logo is missing', () => {
    const fixture = { ...actualFixture, awayTeamLogo: 'https://example.com/logos/chelsea.png' } as any;
    delete fixture.homeTeamLogo;
    const view = mount(<FixtureCard fixture={fixture} isEntitled={false} />);
    const images = view.container.querySelectorAll('img');
    expect(images.length).toBe(1);
    expect(images[0].getAttribute('src')).toBe('https://example.com/logos/chelsea.png');
    expect(view.container.textContent).toContain('AR');
    view.unmount();
  });

  it('falls back to team initials when the away team logo is missing', () => {
    const fixture = { ...actualFixture, homeTeamLogo: 'https://example.com/logos/arsenal.png' } as any;
    delete fixture.awayTeamLogo;
    const view = mount(<FixtureCard fixture={fixture} isEntitled={false} />);
    const images = view.container.querySelectorAll('img');
    expect(images.length).toBe(1);
    expect(images[0].getAttribute('src')).toBe('https://example.com/logos/arsenal.png');
    expect(view.container.textContent).toContain('CH');
    view.unmount();
  });

  it('renders gracefully when team metadata is missing entirely', () => {
    const fixture = { ...actualFixture } as any;
    delete fixture.homeTeam;
    delete fixture.awayTeam;
    delete fixture.title;
    fixture.items = [];
    const view = mount(<FixtureCard fixture={fixture} isEntitled={false} />);
    expect(view.container.textContent).toContain('Home Team');
    expect(view.container.textContent).toContain('Away Team');
    view.unmount();
  });

  it('does not use a  when no logo exists (initials fallback only)', () => {
    const fixture = { ...actualFixture } as any;
    delete fixture.homeTeamLogo;
    delete fixture.awayTeamLogo;
    const view = mount(<FixtureCard fixture={fixture} isEntitled={false} />);
    expect(view.container.querySelectorAll('img').length).toBe(0);
    expect(view.container.textContent).toContain('AR');
    expect(view.container.textContent).toContain('CH');
    view.unmount();
  });

  it('does not error when odds are missing', () => {
    const fixture = { ...actualFixture, prediction: { market: 'Match Result', selection: 'Home' } } as any;
    const view = mount(<FixtureCard fixture={fixture} isEntitled={true} />);
    expect(view.container.textContent).toContain('Match Result');
    expect(view.container.textContent).not.toContain('Odds');
    view.unmount();
  });

  it('renders a valid fixture with items and kickoff correctly', () => {
    const view = mount(<FixtureCard fixture={actualFixture as any} isEntitled={false} />);
    expect(view.container.textContent).toContain('Arsenal');
    expect(view.container.textContent).toContain('Chelsea');
    expect(view.container.textContent).toContain('VS');
    // Kickoff is rendered in UTC (15:00Z stays 15:00).
    expect(view.container.textContent).toContain('15:00');
    view.unmount();
  });

  it('converts kickoff from provider UTC to the section UTC time convention', () => {
    // 19:00Z kickoff must render as 19:00, not a host-timezone shifted value.
    const fixture = { ...actualFixture, scheduledAt: '2026-11-28T19:00:00.000Z' } as any;
    const view = mount(<FixtureCard fixture={fixture} isEntitled={false} />);
    expect(view.container.textContent).toContain('19:00');
    view.unmount();
  });

  it('does not throw when scheduledAt is missing or invalid', () => {
    const fixture = { ...actualFixture, scheduledAt: 'not-a-date' } as any;
    expect(() => {
      const view = mount(<FixtureCard fixture={fixture} isEntitled={false} />);
      view.unmount();
    }).not.toThrow();
  });
});
