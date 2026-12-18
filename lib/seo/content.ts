/**
 * Original educational content for SEO landing pages.
 * Markets listed here must match markets the prediction engine supports
 * (prisma MarketType enum). No performance claims are made.
 */
export interface GuideSection { heading: string; paragraphs: string[] }
export interface Guide {
  slug: string;
  title: string;
  description: string;
  intro: string;
  sections: GuideSection[];
}

export const GUIDES: Guide[] = [
  {
    slug: 'understanding-football-odds',
    title: 'Understanding Football Odds: A Beginner Guide',
    description: 'How decimal football odds work, what implied probability means, and how to judge whether a price offers value before placing a bet.',
    intro: 'Odds are simply a price. Understanding how that price relates to probability is the single most useful skill for anyone reading football predictions, because a prediction is only useful if the odds available are fair for the risk involved.',
    sections: [
      { heading: 'Decimal odds explained', paragraphs: [
        'With decimal odds, your total return is your stake multiplied by the odds. A winning £10 bet at odds of 2.50 returns £25 in total, which is £15 profit plus your £10 stake back. Odds of 2.00 are known as "evens": you double your money if you win.',
        'Shorter odds mean the bookmaker considers the outcome more likely; longer odds mean it is considered less likely but pays more when it happens. Neither is automatically good or bad value — that depends on how likely the outcome really is.'] },
      { heading: 'Implied probability', paragraphs: [
        'Every price implies a probability: divide 1 by the decimal odds. Odds of 2.00 imply 50%, odds of 4.00 imply 25%, and odds of 1.50 imply about 67%. Comparing the implied probability with your own estimate is how value is judged. If you believe a team wins 60% of the time but the odds imply only 50%, the price may offer value. If the odds imply 70%, it probably does not.',
        'Bookmakers build a margin into their prices, so the implied probabilities for all outcomes in a match add up to more than 100%. That margin is their edge, and it is why consistently beating the odds is difficult.'] },
      { heading: 'Using odds with predictions', paragraphs: [
        'When you read a prediction, check the current odds before acting. Prices move as team news breaks and money comes in, and a tip that was good value at 2.20 may be poor value at 1.80. Never chase a price that has already shortened significantly.',
        'Predictions are opinions based on data, not certainties. Stake only what you can afford to lose, and treat any single result — win or lose — as part of a long-run process rather than proof a method works.'] },
    ],
  },
  {
    slug: 'how-btts-predictions-work',
    title: 'How BTTS Predictions Work (Both Teams To Score)',
    description: 'What both teams to score (BTTS) means, which statistics matter, and how analysts identify matches where both teams are likely to score.',
    intro: 'BTTS — both teams to score — is one of the most popular football betting markets because it does not require picking a winner. You are simply predicting whether each team will score at least once in the match.',
    sections: [
      { heading: 'What BTTS means', paragraphs: [
        'A BTTS "yes" bet wins if both teams score at least one goal, regardless of the final result: 1-1, 2-1 and 3-2 all win, while 2-0, 0-0 and 1-0 all lose. A BTTS "no" bet wins if at least one team fails to score.',
        'Because only one goal from each side is needed, BTTS often stays alive deep into a match, which is part of its appeal.'] },
      { heading: 'Statistics analysts look at', paragraphs: [
        'The starting point is each team\'s scoring and conceding record: how often they score, how often they keep clean sheets, and how those numbers split home and away. A team that scores in 90% of home games facing a side that concedes in 85% of away games is a natural BTTS candidate — provided the reverse fixture logic also holds for the other team.',
        'Expected goals (xG) for and against, recent form, attacking injuries, and tactical style all refine the picture. Open, attacking teams produce BTTS more often; cautious, low-block sides produce it less. League context matters too: some leagues average well over 2.5 goals per game, others far fewer.'] },
      { heading: 'Common mistakes', paragraphs: [
        'Backing BTTS purely because both teams are "attacking" without checking clean-sheet rates is a frequent error. So is ignoring price: BTTS yes is often priced short in obvious matches, and a short price needs a very high strike rate to be worthwhile.',
        'As with any market, no BTTS prediction is guaranteed. Judge tips over a large sample and check our results archive to see how predictions have actually performed.'] },
    ],
  },
  {
    slug: 'over-under-goals-explained',
    title: 'Over/Under Goals Explained: The 2.5 Goals Market',
    description: 'How over/under 2.5 goals betting works, what drives total goals in a match, and how to read over 2.5 and under 2.5 predictions.',
    intro: 'The over/under goals market asks a simple question: will the match produce more or fewer goals than a set line? The most common line is 2.5, meaning over wins with three or more total goals and under wins with two or fewer.',
    sections: [
      { heading: 'How the 2.5 line works', paragraphs: [
        'Because the line is a half-goal, there is no push or refund: 3+ goals settles over, 0-2 goals settles under. Other lines exist (1.5, 3.5), but 2.5 sits close to the average goals per game in most major leagues, which makes it the most balanced and liquid market.'] },
      { heading: 'What drives total goals', paragraphs: [
        'Analysts combine both teams\' scoring and conceding rates, expected goals data, pace of play, and game state incentives. Matches where both teams need a win tend to open up; matches where a draw suits both sides often stay tight. Early goals change everything, which is why in-play prices swing so quickly.',
        'Home advantage, weather, fixture congestion and squad rotation also matter. A rotated side in a cup match, for example, can be far more vulnerable defensively than its league record suggests.'] },
      { heading: 'Reading over/under predictions', paragraphs: [
        'A good over 2.5 prediction explains why goals are expected: weak defences, strong attacks, tactical mismatch, or a must-win situation. A good under 2.5 prediction explains the opposite. Be sceptical of tips with no reasoning, and always compare the reasoning with the price on offer.',
        'Goals markets are volatile: one match proves nothing. Evaluate any tipster, including us, over hundreds of settled predictions — our archive shows won and lost results transparently.'] },
    ],
  },
  {
    slug: 'double-chance-explained',
    title: 'Double Chance Betting Explained',
    description: 'What double chance means in football betting, how the three options work, when it makes sense, and why the shorter odds need care.',
    intro: 'Double chance lets you cover two of the three possible match outcomes with a single bet: home win or draw (1X), away win or draw (X2), or home win or away win (12, meaning no draw).',
    sections: [
      { heading: 'The three double chance options', paragraphs: [
        '1X wins if the home team wins or the match is drawn. X2 wins if the away team wins or the match is drawn. 12 wins if either team wins and loses only on a draw. In exchange for covering two outcomes, the odds are shorter than backing a single result.'] },
      { heading: 'When double chance makes sense', paragraphs: [
        'It suits matches where you have a strong view against one outcome but are less sure between the other two — for example, a solid home side that rarely loses but draws often. It is also used in accumulators to reduce risk on individual legs, though each safer leg also reduces the total payout.'] },
      { heading: 'The price trap', paragraphs: [
        'Short odds demand high strike rates. A double chance bet at 1.25 must win more than 80% of the time just to break even, before the bookmaker margin. Many punters lose slowly by backing "safe" double chances at prices that are actually poor value.',
        'Before following any double chance tip, ask what probability the price implies and whether the reasoning genuinely supports a higher chance. Our predictions explain the reasoning so you can judge for yourself.'] },
    ],
  },
  {
    slug: 'how-football-accumulators-work',
    title: 'How Football Accumulators (Accas) Work',
    description: 'How accumulator bets combine selections, how booking codes work, why accas are hard to win, and how to build them more sensibly.',
    intro: 'An accumulator — or acca — combines several selections into one bet. Every selection must win for the bet to pay out, and the odds multiply together, which is how small stakes can produce large potential returns.',
    sections: [
      { heading: 'How acca odds multiply', paragraphs: [
        'If you combine four selections at odds of 2.00 each, the combined odds are 2 × 2 × 2 × 2 = 16.00. That looks attractive, but the probability multiplies too: four genuine 50% chances combine to roughly a 6% chance overall, before the bookmaker margin on each leg.'] },
      { heading: 'Booking codes', paragraphs: [
        'A booking code is a short code a bookmaker generates for a pre-built bet slip. Entering the code loads the exact selections into your slip so you do not have to find each match manually. PredictPro tips include booking codes where available so subscribers can load selections quickly — always check the selections and odds in your slip before confirming, as prices may have moved.'] },
      { heading: 'Building accas more sensibly', paragraphs: [
        'Fewer legs means a higher chance of winning. Mixing in very short-priced selections adds risk for little extra return. And remember that bookmaker margins compound across legs, so long accas are among the most profitable products bookmakers sell.',
        'Treat accas as entertainment with money you can afford to lose, not as an income strategy. No accumulator tip is guaranteed, however confident it sounds.'] },
    ],
  },
  {
    slug: 'understanding-prediction-confidence',
    title: 'Understanding Prediction Confidence Ratings',
    description: 'What confidence ratings on football predictions actually mean, why they are not guarantees, and how to use them alongside odds.',
    intro: 'Many prediction services attach a confidence rating to each tip. Used properly, it helps you compare selections; misunderstood, it creates false certainty. This guide explains what confidence can and cannot tell you.',
    sections: [
      { heading: 'What confidence represents', paragraphs: [
        'A confidence rating summarises how strongly the available evidence — form, statistics, team news, tactical match-up — supports a selection relative to other selections. Higher confidence means the analyst or model sees a clearer edge; it does not mean the outcome is certain, and it is not a mathematically calibrated probability unless the provider proves calibration over a large sample.'] },
      { heading: 'Confidence versus odds', paragraphs: [
        'Confidence only becomes useful next to a price. A high-confidence tip at very short odds may still be poor value, while a medium-confidence tip at generous odds may be good value. Always convert odds to implied probability and ask whether the evidence justifies a higher chance.'] },
      { heading: 'Judging confidence over time', paragraphs: [
        'The honest test is the settled record: do high-confidence tips actually win more often than medium ones, over hundreds of predictions? Providers who publish a full won/lost archive — as PredictPro does — let you check. Providers who only show winning screenshots do not.'] },
    ],
  },
  {
    slug: 'how-to-evaluate-prediction-statistics',
    title: 'How To Evaluate Football Prediction Statistics',
    description: 'How to judge a tipster track record properly: sample size, odds, strike rate, yield, voided bets and why screenshots prove nothing.',
    intro: 'Anyone can show a winning bet slip. Evaluating whether a prediction service is genuinely good requires looking at the complete record, the odds taken, and how results were settled.',
    sections: [
      { heading: 'Sample size and completeness', paragraphs: [
        'A strike rate over 20 tips means almost nothing; over 500 settled tips it starts to mean something. The record must include every published prediction — wins, losses and voids — with settlement rules stated. If losers quietly disappear, the statistics are marketing, not evidence.'] },
      { heading: 'Strike rate is not profit', paragraphs: [
        'Winning 70% of bets at average odds of 1.30 loses money. Winning 45% at average odds of 2.50 makes money. Always ask for average odds and yield (profit divided by total staked) alongside strike rate, and check whether odds quoted were actually available when tips were published.'] },
      { heading: 'Voids, postponements and settlement', paragraphs: [
        'Postponed or abandoned matches should be voided, not counted as wins or quietly removed. Check how a provider treats them, and whether settled predictions can be edited after the event. On PredictPro, published predictions and their settled outcomes are kept in a public archive so performance can be inspected rather than taken on trust.'] },
    ],
  },
];

export interface MarketPage {
  slug: string;
  market: string;
  title: string;
  description: string;
  intro: string;
  points: string[];
  guideSlug: string;
}

export const MARKET_PAGES: MarketPage[] = [
  { slug: 'btts', market: 'BTTS', title: 'BTTS Predictions Today — Both Teams To Score Tips',
    description: 'Both teams to score (BTTS) football predictions and tips, with booking codes and a transparent results archive.',
    intro: 'Both teams to score tips focus on matches where each side is likely to find the net at least once, regardless of who wins. Our analysts weigh scoring and clean-sheet records, expected goals, and tactical style before publishing a BTTS selection.',
    points: ['Home and away scoring/conceding splits checked for every selection', 'Expected-goals and recent-form context, not just league position', 'Booking codes included for subscribers where available', 'Every settled tip kept in the public results archive'],
    guideSlug: 'how-btts-predictions-work' },
  { slug: 'over-2-5-goals', market: 'OVER_UNDER_2_5', title: 'Over 2.5 Goals Predictions Today',
    description: 'Over 2.5 goals football predictions and betting tips with reasoning, booking codes and transparent settled results.',
    intro: 'Over 2.5 goals selections target matches expected to produce at least three goals. We look for weak defences, strong attacks, open tactical match-ups and game states that force both teams to chase the result.',
    points: ['Goals for/against and xG trends for both teams', 'Motivation and game-state analysis (must-win, cup ties, derbies)', 'Prices checked against implied probability before publishing', 'Full won/lost archive — no deleted losers'],
    guideSlug: 'over-under-goals-explained' },
  { slug: 'under-2-5-goals', market: 'OVER_UNDER_2_5', title: 'Under 2.5 Goals Predictions Today',
    description: 'Under 2.5 goals football predictions and tips for tight, low-scoring matches, with reasoning and transparent results.',
    intro: 'Under 2.5 goals selections target tight matches where defences, cautious tactics or low attacking output point to two goals or fewer. These tips reward patience and price discipline.',
    points: ['Clean-sheet rates and low xG match-ups identified', 'Cautious tactical set-ups and draw-friendly game states', 'Short prices rejected when implied probability is too high', 'Settled results published in the archive'],
    guideSlug: 'over-under-goals-explained' },
  { slug: 'double-chance', market: 'DOUBLE_CHANCE', title: 'Double Chance Predictions Today',
    description: 'Double chance football predictions (1X, X2, 12) with reasoning, booking codes and a transparent track record.',
    intro: 'Double chance tips cover two of the three match outcomes. They suit matches where one result looks unlikely but the other two are hard to separate — provided the price still offers value.',
    points: ['Selections screened against implied probability, not just safety', 'Useful accumulator legs with booking codes for subscribers', 'Reasoning published with every tip', 'Complete settled archive for verification'],
    guideSlug: 'double-chance-explained' },
  { slug: 'match-winner', market: 'MATCH_RESULT', title: 'Match Winner Predictions Today — 1X2 Tips',
    description: 'Match winner (1X2) football predictions and tips for today, with analysis, booking codes and transparent results.',
    intro: 'Match winner predictions are the classic 1X2 market: home win, draw, or away win. Our analysis combines form, home/away splits, team news and tactical match-ups to identify where the price underestimates a team.',
    points: ['Form, splits and team-news checks before publishing', 'Draw risk assessed explicitly, not ignored', 'Odds compared with implied probability', 'Won and lost tips both kept in the archive'],
    guideSlug: 'understanding-football-odds' },
  { slug: 'correct-score', market: 'CORRECT_SCORE', title: 'Correct Score Predictions Today',
    description: 'Correct score football predictions explained honestly: high odds, low probability, and how to approach the market sensibly.',
    intro: 'Correct score is the hardest mainstream market: even the most likely single scoreline usually has well under a 20% chance. We publish correct score selections sparingly and explain the reasoning, because pretending otherwise would be dishonest.',
    points: ['Scoreline probabilities grounded in goals data', 'Small-stakes entertainment market — treated as such', 'No guaranteed-score claims, ever', 'Settled outcomes visible in the archive'],
    guideSlug: 'understanding-prediction-confidence' },
];
