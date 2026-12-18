import LeaguePage from '@/components/LeaguePage';
import { buildMetadata } from '@/lib/seo/metadata';
import { LEAGUES } from '@/lib/seo/leagues';

const league = LEAGUES.find((l) => l.slug === 'la-liga')!;

export const metadata = buildMetadata({
  title: 'La Liga Predictions & Betting Tips Today | PredictPro',
  description: league.description,
  pathname: '/leagues/la-liga',
});

export const dynamic = 'force-dynamic';

export default function Page() {
  return <LeaguePage league={league} />;
}
