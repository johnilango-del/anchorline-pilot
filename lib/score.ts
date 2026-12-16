// Picks which stories deserve the AI's attention: clear company events first, market chatter last.
import type { NewsItem } from "./types";

interface EventType { label: string; points: number; test: RegExp[] } // every pattern must match

const FIGURES = /\b(EPS|earnings|revenue|sales|profit|results|quarter|quarterly|Q[1-4]|FY\d*)\b/i;
const AHEAD = /\b(beats?|tops|topped|exceed(s|ed)?|surpass(es|ed)?|better[- ]than[- ]expected|stronger[- ]than[- ]expected|above (the )?(analyst |consensus )?(estimates?|consensus|expectations)|record (revenue|sales|earnings|profit|quarter))\b/i;
const OUTLOOK = /\b(guidance|outlook|forecasts?|projections?)\b/i;

const GOOD: EventType[] = [
  { label: "earnings beat", points: 10, test: [AHEAD, FIGURES] },
  { label: "raised guidance", points: 10, test: [/\b(raises?|raised|lifts?|lifted|boosts?|boosted|hikes?|hiked|increases?|increased)\b[^.]{0,60}\b(guidance|outlook|forecasts?|projections?)\b/i] },
  { label: "regulatory approval", points: 10, test: [/\bFDA\b/i, /\b(approv(es|ed|al)|clears|cleared|clearance|granted|grants|fast track|breakthrough|priority review|accepts|accepted)\b/i] },
  { label: "successful trial", points: 8, test: [/\b(phase (1|2|3|i{1,3})\w?|pivotal|top-?line)\b/i, /\b(positive|met (its |the |all )?(primary|endpoint)|significant(ly)?|success(ful)?)\b/i] },
  { label: "merger or acquisition", points: 9, test: [/\b(to acquire|acquires|acquired by|acquisition of|to be acquired|merger|buyout|buy ?out|take[- ]private|takeover|tender offer|to merge)\b/i] },
  { label: "contract win", points: 8, test: [/\b(awarded|wins?|won|secures?|secured|signs?|signed|lands|receives?|received|inks)\b[^.]{0,90}\b(contracts?|orders?|agreement|deal|award)\b/i] },
  { label: "analyst upgrade", points: 7, test: [/\b(upgrades?|upgraded)\b/i] },
  { label: "new buy rating", points: 5, test: [/\binitiates?\b[^.]{0,80}\b(buy|overweight|outperform)\b/i] },
  { label: "partnership or buyback", points: 4, test: [/\b(partnership|partners with|collaboration|share repurchase|buyback|special dividend)\b/i] },
  { label: "higher price target", points: 3, test: [/\braises?\b[^.]{0,40}\bprice target\b/i] },
];

// Clear events too, but the pilot only ever buys, so they come after good news.
const BAD: EventType[] = [
  { label: "earnings miss", points: 3, test: [/\b(miss(es|ed)?|below (the )?(analyst |consensus )?(estimates?|consensus|expectations)|worse[- ]than[- ]expected|falls? short)\b/i, FIGURES] },
  { label: "cut guidance", points: 3, test: [/\b(cuts?|lowers?|lowered|slash(es|ed)?|withdraws?|reduces?|trims?)\b/i, OUTLOOK] },
  { label: "regulatory rejection", points: 3, test: [/\b(complete response letter|clinical hold|FDA (rejects|declines))\b/i] },
  { label: "analyst downgrade", points: 2, test: [/\bdowngrade[sd]?\b/i] },
];

const CHATTER = /\b(movers?|stocks? (to watch|moving)|top \d+|\d+ (stocks|analysts)|market (update|wrap|recap|clubhouse)|wall street|futures|s&p 500|nasdaq (index|composite)|dow jones|options? (activity|traders?|market)|whales?|unusual|short interest|how to earn|if you (had )?invested|\$?\d+ invested|peers?|versus|vs\.? (industry|competitors)|industry comparison|deep dive|a look (at|into)|what('s| is) going on|what analysts|analyst (insights|perspectives|ratings)|expert outlook|earnings (preview|scheduled)|preview|(what|here's what) to (expect|know)|price over earnings|p\/e ratio|insider|ETFs?|crypto|bitcoin)\b/i;
const RUMOUR = /\b(rumou?rs?|reportedly|said to be|sources say|considering|exploring|mulls?|speculation|could|may be)\b/i;

export interface Scored { score: number; event: string | null }

const matches = (e: EventType, text: string) => e.test.every((t) => t.test(text));

/** Higher is better. A story with no recognised company event gets `event: null`. */
export function scoreStory(i: NewsItem, now: Date): Scored {
  const intro = i.summary.slice(0, 700);
  const full = `${i.headline}. ${intro}`;
  const strongest = (types: EventType[]) => types
    .map((e) => ({ label: e.label, points: matches(e, i.headline) ? e.points : matches(e, full) ? e.points * 0.6 : 0 }))
    .reduce((a, b) => (b.points > a.points ? b : a));
  const good = strongest(GOOD);
  const bad = strongest(BAD);
  const event = good.points > 0 ? good : bad.points > 0 ? bad : null;

  let score = event?.points ?? 0;
  if (good.points > 0 && bad.points > 0) score -= 3; // mixed news
  if (event && /[$€£]\s?\d|\d(\.\d+)?\s?%/.test(full)) score += 2; // real figures
  if (CHATTER.test(i.headline)) score -= 6;
  if (RUMOUR.test(i.headline)) score -= 3;
  const ageHours = (now.getTime() - new Date(i.published_at).getTime()) / 3600_000;
  score += Math.max(0, 2 - ageHours / 12); // up to 2 points for being fresh
  return { score, event: event?.label ?? null };
}

const FUND_NAME = /\b(ETFs?|ETNs?|funds?|iShares|SPDR|ProShares|Direxion|Grayscale|leveraged|[23]x|index|warrants?|rights|preferred|acquisition (corp|company|co)\b.*|blank check)\b/i;

/** Funds, warrants and shell companies: not a business with its own news. */
export const isFund = (name: string) => FUND_NAME.test(name);
