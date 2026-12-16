// Official company filings (8-K) from the US regulator.
import { env } from "./config";
import { getWithRetry, mapLimit } from "./http";
import type { NewsItem } from "./types";
import { SYMBOL_PATTERN } from "./rules";

// 8-K sections that can contain real business news.
const USEFUL = /Item\s+(1\.01|2\.01|2\.02|7\.01|8\.01)/;

const headers = () => ({ "User-Agent": `news-reader/1.0 ${env("GMAIL_ADDRESS")}` });

export const plain = (html: string) =>
  html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#8217;|&rsquo;|&#39;/g, "'").replace(/&#\d+;|&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim();

async function text(url: string): Promise<string> {
  const res = await getWithRetry(url, headers(), 2);
  if (!res.ok) throw new Error(`SEC EDGAR answered ${res.status}`);
  return res.text();
}

export function parseFeed(xml: string) {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].flatMap(([, e]) => {
    const title = plain(e.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "");
    const link = e.match(/<link[^>]*href="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
    const updated = e.match(/<updated>([^<]+)</)?.[1];
    const summary = plain(plain(e.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ?? ""));
    const m = title.match(/^8-K\s+-\s+(.*?)\s+\((\d{10})\)/);
    if (!m || !link || !updated) return [];
    return [{ company: m[1], cik: Number(m[2]), link, updated, summary }];
  });
}

/** Finds the attached press release, where the actual news usually is. */
async function pressRelease(indexUrl: string): Promise<string> {
  const index = await text(indexUrl);
  const row = [...index.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((m) => m[0]).find((r) => /EX-99/i.test(r));
  const href = row?.match(/href="(\/Archives\/[^"]+\.html?)"/i)?.[1];
  return href ? plain(await text(`https://www.sec.gov${href}`)).slice(0, 1200) : "";
}

export async function getFilings(since: Date, limit: number): Promise<NewsItem[]> {
  const xml = await text("https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&company=&dateb=&owner=include&count=100&output=atom");
  const entries = parseFeed(xml).filter((e) => new Date(e.updated) >= since && USEFUL.test(e.summary));
  if (!entries.length) return [];
  const map = JSON.parse(await text("https://www.sec.gov/files/company_tickers.json")) as Record<string, { cik_str: number; ticker: string }>;
  const tickers = new Map<number, string>();
  // The first ticker listed for a company is its main share class.
  for (const r of Object.values(map)) if (!tickers.has(r.cik_str)) tickers.set(r.cik_str, r.ticker);

  const seen = new Set<string>();
  const picked = entries.flatMap((e) => {
    const symbol = tickers.get(e.cik)?.replace("-", ".");
    if (!symbol || !SYMBOL_PATTERN.test(symbol) || seen.has(symbol)) return [];
    seen.add(symbol);
    return [{ ...e, symbol }];
  }).slice(0, limit);

  return mapLimit(picked, 3, async (e) => {
    const body = await pressRelease(e.link).catch(() => "");
    return {
      symbol: e.symbol, source: "SEC EDGAR", url: e.link, published_at: e.updated,
      headline: `${e.company} filed an 8-K with the SEC`,
      summary: `${e.summary} ${body}`.trim().slice(0, 1500),
    };
  });
}
