import LeaguePage from '@/components/LeaguePage';
import { buildMetadata } from '@/lib/seo/metadata';
import { LEAGUES } from '@/lib/seo/leagues';

const league = LEAGUES.find((l) => l.slug === 'serie-a')!;

export const metadata = buildMetadata({
  title: 'Serie A Predictions & Betting Tips Today | PredictPro',
  description: league.description,
  pathname: '/leagues/serie-a',
});

export const dynamic = 'force-dynamic';

export default function Page() {
  return <LeaguePage league={league} />;
}
