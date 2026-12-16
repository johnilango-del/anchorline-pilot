import * as alpaca from "./alpaca";
import { MAX_CANDIDATES, MAX_SEC_CANDIDATES, MIN_DAILY_DOLLARS, MIN_PRICE, NEWS_HOURS, safeError } from "./config";
import { getFilings, plain } from "./edgar";
import { mapLimit } from "./http";
import { isFund, scoreStory, type Scored } from "./score";
import { sourceBlocked, symbolBlocked, SYMBOL_PATTERN } from "./rules";
import type { Candidate, NewsItem, Rules } from "./types";

const sourceName = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : "Unknown");

/** Round-up articles naming many stocks are dropped: they are not specific enough to trade on. */
export function toItems(articles: alpaca.Article[]): NewsItem[] {
  return articles.flatMap((a) => {
    const symbols = [...new Set(a.symbols ?? [])].filter((s) => SYMBOL_PATTERN.test(s));
    if (!symbols.length || symbols.length > 3 || !/^https?:\/\//.test(a.url ?? "")) return [];
    return symbols.map((symbol) => ({
      symbol, headline: plain(a.headline), summary: plain(a.summary ?? "").slice(0, 800),
      source: sourceName(a.source), url: a.url, published_at: a.created_at,
    }));
  });
}

export async function gatherCandidates(o: {
  now: Date; today: string; rules: Rules;
  excludeSymbols: Set<string>; usedUrls: Set<string>;
  /** When each stock was last bought: only newer stories count for it. */
  boughtAt?: Map<string, string>;
}): Promise<{ candidates: Candidate[]; found: number; withEvent: number; warnings: string[] }> {
  const since = new Date(o.now.getTime() - NEWS_HOURS * 3600_000);
  const warnings: string[] = [];
  const [news, filings] = await Promise.allSettled([
    alpaca.getNews(since, o.now).then(toItems),
    getFilings(since, MAX_SEC_CANDIDATES * 2),
  ]);
  if (filings.status === "rejected") {
    warnings.push(`SEC filings were unavailable (${safeError(filings.reason)}); used Alpaca news only.`);
  }
  if (news.status === "rejected") {
    if (filings.status === "rejected") throw news.reason;
    warnings.push(`Alpaca news was unavailable (${safeError(news.reason)}); used SEC filings only.`);
  }
  const ok = (i: NewsItem) =>
    new Date(i.published_at) >= since &&
    !(o.boughtAt?.has(i.symbol) && new Date(i.published_at) <= new Date(o.boughtAt.get(i.symbol)!)) && !o.excludeSymbols.has(i.symbol) && !o.usedUrls.has(i.url) &&
    !symbolBlocked(i.symbol, o.rules) && !sourceBlocked(i.source, o.rules);

  const items = [news, filings].flatMap((r) => (r.status === "fulfilled" ? r.value.filter(ok) : []));
  const scored = items.map((i) => ({ ...i, ...scoreStory(i, o.now) }));
  type Story = NewsItem & Scored;
  const best = (a: Story, b: Story) => b.score - a.score || new Date(b.published_at).getTime() - new Date(a.published_at).getTime();

  // One story per stock: the one with the clearest event.
  const bySymbol = new Map<string, Story>();
  for (const i of scored.sort(best)) if (!bySymbol.has(i.symbol)) bySymbol.set(i.symbol, i);
  const all = [...bySymbol.values()];
  if (!all.length) return { candidates: [], found: 0, withEvent: 0, warnings };

  const prices = await alpaca.getPrices(all.map((i) => i.symbol), o.today);
  let sec = 0;
  const shortlist = all
    .filter((i) => {
      const p = prices.get(i.symbol);
      return !!p && p.price >= MIN_PRICE && p.dailyDollars >= MIN_DAILY_DOLLARS;
    })
    // Stories without a clear event are only used if they are at least not market chatter.
    .filter((i) => i.event !== null || i.score >= 0)
    .filter((i) => i.source !== "SEC EDGAR" || ++sec <= MAX_SEC_CANDIDATES)
    // Ask Alpaca about some extra, since funds and untradable stocks will drop out.
    .slice(0, MAX_CANDIDATES + 30);
  const usable = await mapLimit(shortlist, 6, async (i) => {
    const a = await alpaca.getAsset(i.symbol).catch(() => null);
    return !!a && a.class === "us_equity" && a.status === "active" && a.tradable && a.exchange !== "OTC" && !isFund(a.name ?? "");
  });
  const candidates = shortlist.filter((_, n) => usable[n]).slice(0, MAX_CANDIDATES).map(({ score: _score, ...i }, n) => {
    const p = prices.get(i.symbol)!;
    return { ...i, id: `c${n + 1}`, price: p.price, change_pct: p.changePct };
  });
  return { candidates, found: all.length, withEvent: candidates.filter((c) => c.event).length, warnings };
}
