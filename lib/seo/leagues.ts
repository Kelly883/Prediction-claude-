export interface LeagueInfo {
  slug: string;
  name: string;
  /** Value stored on PredictionItem.league */
  dbName: string;
  description: string;
  intro: string;
}

export const LEAGUES: LeagueInfo[] = [
  { slug: 'premier-league', name: 'Premier League', dbName: 'Premier League',
    description: 'Premier League predictions and betting tips with booking codes, upcoming fixtures from our published selections, and transparent settled results.',
    intro: "England's top flight is the most-watched league in the world and one of the hardest to predict: squad depth, fixture congestion and tactical variety mean favourites drop points regularly. Our Premier League analysis weighs home/away splits, expected goals, team news and price before any selection is published." },
  { slug: 'la-liga', name: 'La Liga', dbName: 'La Liga',
    description: 'La Liga predictions and betting tips with booking codes, published selections and transparent settled results.',
    intro: "Spain's La Liga combines technical, possession-based football with strong home advantage outside the biggest clubs. Low-scoring, controlled matches are common, which shapes how we approach goals and handicap markets in this league." },
  { slug: 'serie-a', name: 'Serie A', dbName: 'Serie A',
    description: 'Serie A predictions and betting tips with booking codes, published selections and transparent settled results.',
    intro: "Italy's Serie A remains tactically sophisticated, with organised defences and fine margins deciding many matches. Draws and under-goals outcomes feature heavily in our Serie A analysis, alongside form and team-news checks." },
  { slug: 'bundesliga', name: 'Bundesliga', dbName: 'Bundesliga',
    description: 'Bundesliga predictions and betting tips with booking codes, published selections and transparent settled results.',
    intro: "Germany's Bundesliga is among Europe's highest-scoring major leagues, with aggressive pressing and open transitions. That profile makes goals markets central to our Bundesliga coverage, balanced against price discipline." },
  { slug: 'champions-league', name: 'Champions League', dbName: 'Champions League',
    description: 'Champions League predictions and betting tips with booking codes, published selections and transparent settled results.',
    intro: "The UEFA Champions League pits elite clubs from different domestic styles against each other, often with rotation and two-legged tactical caution in knockout rounds. Our analysis accounts for aggregate score, away-goal context and squad rotation." },
];
