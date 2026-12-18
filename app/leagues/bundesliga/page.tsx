import LeaguePage from '@/components/LeaguePage';
import { buildMetadata } from '@/lib/seo/metadata';
import { LEAGUES } from '@/lib/seo/leagues';

const league = LEAGUES.find((l) => l.slug === 'bundesliga')!;

export const metadata = buildMetadata({
  title: 'Bundesliga Predictions & Betting Tips Today | PredictPro',
  description: league.description,
  pathname: '/leagues/bundesliga',
});

export const dynamic = 'force-dynamic';

export default function Page() {
  return <LeaguePage league={league} />;
}
