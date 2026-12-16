import { ALPACA_DATA_URL, ALPACA_TRADING_URL, env } from "./config";
import { getWithRetry } from "./http";
import { SYMBOL_PATTERN } from "./rules";

const headers = () => ({
  "APCA-API-KEY-ID": env("ALPACA_API_KEY_ID"),
  "APCA-API-SECRET-KEY": env("ALPACA_API_SECRET_KEY"),
});

export class AlpacaError extends Error {
  constructor(public status: number, message: string) {
    super(`Alpaca (${status}): ${message}`);
  }
}

async function read<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 200);
    try { msg = JSON.parse(text).message ?? msg; } catch { /* not JSON */ }
    throw new AlpacaError(res.status, msg);
  }
  return (text ? JSON.parse(text) : null) as T;
}

const trading = async <T>(path: string) => read<T>(await getWithRetry(ALPACA_TRADING_URL + path, headers()));
const data = async <T>(path: string) => read<T>(await getWithRetry(ALPACA_DATA_URL + path, headers()));

export interface Order {
  id: string; client_order_id: string; symbol: string; side: "buy" | "sell"; status: string;
  qty: string; filled_qty: string; filled_avg_price: string | null; filled_at: string | null;
}
export interface Position { symbol: string; qty: string; qty_available?: string; market_value: string; avg_entry_price: string; current_price: string; unrealized_pl: string }

export interface Account { equity: number; cash: number; previousClose: number; blocked: boolean }

export async function getAccount(): Promise<Account> {
  const a = await trading<Record<string, string | boolean>>("/v2/account");
  return {
    equity: Number(a.equity),
    cash: Number(a.cash),
    previousClose: Number(a.last_equity),
    blocked: Boolean(a.trading_blocked || a.account_blocked),
  };
}

export const getClock = () => trading<{ timestamp: string; is_open: boolean; next_open: string; next_close: string }>("/v2/clock");
export const getCalendar = (start: string, end: string) =>
  trading<{ date: string; open: string; close: string }[]>(`/v2/calendar?start=${start}&end=${end}`);
export const getPositions = () => trading<Position[]>("/v2/positions");
export const getOpenOrders = () => trading<Order[]>("/v2/orders?status=open&limit=500");

async function orNull<T>(p: Promise<T>): Promise<T | null> {
  try { return await p; } catch (e) {
    if (e instanceof AlpacaError && e.status === 404) return null;
    throw e;
  }
}
export const getOrder = (id: string) => orNull(trading<Order>(`/v2/orders/${id}`));
export const getOrderByClientId = (id: string) =>
  orNull(trading<Order>(`/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(id)}`));
export const getAsset = (symbol: string) =>
  orNull(trading<{ name?: string; class: string; exchange: string; status: string; tradable: boolean }>(`/v2/assets/${symbol}`));

/**
 * The only place an order can be created: whole shares, simple market order, for the day.
 * Never retried automatically, so one decision can never become two orders.
 */
export async function submitMarketOrder(o: { symbol: string; qty: number; side: "buy" | "sell"; clientId: string }): Promise<Order> {
  if (!SYMBOL_PATTERN.test(o.symbol)) throw new AlpacaError(422, `refused: ${o.symbol} is not a US stock symbol`);
  if (!Number.isInteger(o.qty) || o.qty < 1) throw new AlpacaError(422, `refused: bad quantity for ${o.symbol}`);
  return read<Order>(
    await fetch(`${ALPACA_TRADING_URL}/v2/orders`, {
      method: "POST",
      headers: { ...headers(), "Content-Type": "application/json" },
      body: JSON.stringify({
        symbol: o.symbol, qty: String(o.qty), side: o.side,
        type: "market", time_in_force: "day", client_order_id: o.clientId,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    }),
  );
}

export async function cancelOrder(id: string): Promise<void> {
  const res = await fetch(`${ALPACA_TRADING_URL}/v2/orders/${id}`, {
    method: "DELETE", headers: headers(), cache: "no-store", signal: AbortSignal.timeout(15_000),
  });
  // 404/422 mean it already filled or ended; the next order check records which.
  if (!res.ok && res.status !== 404 && res.status !== 422) await read(res);
}

export interface Article {
  id: number; headline: string; summary: string; source: string; url: string;
  symbols: string[]; created_at: string; updated_at: string;
}

export async function getNews(start: Date, end: Date, maxPages = 20): Promise<Article[]> {
  const all: Article[] = [];
  let token: string | null = null;
  for (let i = 0; i < maxPages; i++) {
    const q = new URLSearchParams({
      start: start.toISOString(), end: end.toISOString(), limit: "50", sort: "desc",
      exclude_contentless: "false", include_content: "false",
    });
    if (token) q.set("page_token", token);
    const page: { news: Article[]; next_page_token: string | null } = await data(`/v1beta1/news?${q}`);
    all.push(...(page.news ?? []));
    token = page.next_page_token;
    if (!token) break;
  }
  return all;
}

interface Bar { c: number; t: string; v?: number }
interface Snap { latestTrade?: { p: number; t: string }; dailyBar?: Bar; prevDailyBar?: Bar }
export interface Price { price: number; changePct: number | null; dailyDollars: number }

/** IEX is one exchange with roughly 2.5% of US trading, so its volume is scaled up when it is all we have. */
const IEX_SHARE = 0.025;
const busiestDay = (s?: Snap | null) => Math.max(...[s?.dailyBar, s?.prevDailyBar].map((b) => (b?.v ?? 0) * (b?.c ?? 0)));

/** Latest prices. Uses whichever of Alpaca's two free feeds has the more recent trade. */
export async function getPrices(symbols: string[], today: string): Promise<Map<string, Price>> {
  const out = new Map<string, Price>();
  for (let i = 0; i < symbols.length; i += 100) {
    const list = encodeURIComponent(symbols.slice(i, i + 100).join(","));
    const got = await Promise.allSettled(
      ["iex", "delayed_sip"].map((f) => data<Record<string, Snap | null>>(`/v2/stocks/snapshots?symbols=${list}&feed=${f}`)),
    );
    const feeds = got.filter((g) => g.status === "fulfilled").map((g) => g.value);
    const [iex, full] = got.map((g) => (g.status === "fulfilled" ? g.value : null));
    if (!feeds.length) throw (got[0] as PromiseRejectedResult).reason;
    for (const s of symbols.slice(i, i + 100)) {
      const snaps = feeds.map((f) => f[s]).filter((x): x is Snap => !!x?.latestTrade?.p);
      if (!snaps.length) continue;
      const best = snaps.reduce((a, b) => (b.latestTrade!.t > a.latestTrade!.t ? b : a));
      const price = best.latestTrade!.p;
      // Before the open, the newest daily bar is still yesterday's, so it is the "previous close".
      const isTodayBar = best.dailyBar?.t?.slice(0, 10) === today;
      const prev = isTodayBar ? best.prevDailyBar?.c : best.dailyBar?.c;
      out.set(s, {
        price, changePct: prev ? Math.round((price / prev - 1) * 1000) / 10 : null,
        dailyDollars: busiestDay(full?.[s]) || busiestDay(iex?.[s]) / IEX_SHARE,
      });
    }
  }
  return out;
}
