import * as alpaca from "./alpaca";
import { MAX_CANDIDATES, MAX_SEC_CANDIDATES, MIN_PRICE, safeError } from "./config";
import { getFilings, plain } from "./edgar";
import { mapLimit } from "./http";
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
  since: Date; now: Date; today: string; rules: Rules;
  excludeSymbols: Set<string>; usedUrls: Set<string>; trust: (source: string) => number;
}): Promise<{ candidates: Candidate[]; found: number; warnings: string[] }> {
  const warnings: string[] = [];
  const [news, filings] = await Promise.allSettled([
    alpaca.getNews(o.since, o.now).then(toItems),
    getFilings(o.since, MAX_SEC_CANDIDATES * 2),
  ]);
  if (filings.status === "rejected") {
    warnings.push(`SEC filings were unavailable (${safeError(filings.reason)}); used Alpaca news only.`);
  }
  if (news.status === "rejected") {
    if (filings.status === "rejected") throw news.reason;
    warnings.push(`Alpaca news was unavailable (${safeError(news.reason)}); used SEC filings only.`);
  }
  const ok = (i: NewsItem) =>
    new Date(i.published_at) >= o.since && !o.excludeSymbols.has(i.symbol) && !o.usedUrls.has(i.url) &&
    !symbolBlocked(i.symbol, o.rules) && !sourceBlocked(i.source, o.rules);

  const newsItems = news.status === "fulfilled" ? news.value.filter(ok) : [];
  const secItems = filings.status === "fulfilled" ? filings.value.filter(ok) : [];
  const newest = (a: NewsItem, b: NewsItem) => new Date(b.published_at).getTime() - new Date(a.published_at).getTime();

  // One story per stock; a story with a summary beats a bare headline.
  const bySymbol = new Map<string, NewsItem>();
  for (const i of [...newsItems].sort((a, b) => Number(!!b.summary) - Number(!!a.summary) || newest(a, b))) {
    if (!bySymbol.has(i.symbol)) bySymbol.set(i.symbol, i);
  }
  const all = [...bySymbol.values(), ...secItems.filter((i) => !bySymbol.has(i.symbol))];
  if (!all.length) return { candidates: [], found: 0, warnings };

  const prices = await alpaca.getPrices(all.map((i) => i.symbol), o.today);
  const priced = all.filter((i) => (prices.get(i.symbol)?.price ?? 0) >= MIN_PRICE);
  const order = (a: NewsItem, b: NewsItem) => o.trust(b.source) - o.trust(a.source) || newest(a, b);
  const isSec = (i: NewsItem) => i.source === "SEC EDGAR";
  const sec = priced.filter(isSec).sort(order).slice(0, MAX_SEC_CANDIDATES);

  // Ask Alpaca about a few more than needed, since some will not be tradable.
  const shortlist = [...sec, ...priced.filter((i) => !isSec(i)).sort(order)].slice(0, MAX_CANDIDATES + 15);
  const tradable = await mapLimit(shortlist, 6, async (i) => {
    const a = await alpaca.getAsset(i.symbol).catch(() => null);
    return !!a && a.class === "us_equity" && a.status === "active" && a.tradable && a.exchange !== "OTC";
  });
  const candidates = shortlist.filter((_, n) => tradable[n]).slice(0, MAX_CANDIDATES).map((i, n) => {
    const p = prices.get(i.symbol)!;
    return { ...i, id: `c${n + 1}`, price: p.price, change_pct: p.changePct };
  });
  return { candidates, found: all.length, warnings };
}
