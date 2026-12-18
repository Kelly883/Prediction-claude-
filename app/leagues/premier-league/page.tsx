import LeaguePage from '@/components/LeaguePage';
import { buildMetadata } from '@/lib/seo/metadata';
import { LEAGUES } from '@/lib/seo/leagues';

const league = LEAGUES.find((l) => l.slug === 'premier-league')!;

export const metadata = buildMetadata({
  title: 'Premier League Predictions & Betting Tips Today | PredictPro',
  description: league.description,
  pathname: '/leagues/premier-league',
});

export const dynamic = 'force-dynamic';

export default function Page() {
  return <LeaguePage league={league} />;
}
