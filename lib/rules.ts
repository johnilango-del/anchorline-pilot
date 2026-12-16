// The hard rules. Plain code: the AI has no way to change or skip any of this.
import { TARGET_POSITION_PCT, TRUST } from "./config";
import type { Rules } from "./types";

export const DEFAULT_RULES: Rules = {
  version: 1,
  instructions: [],
  max_position_pct: 10,
  min_cash_pct: 10,
  max_hold_trading_days: 3,
  max_new_positions_per_run: 6,
  blocked_symbols: [],
  allowed_symbols_only: [],
  blocked_sources: [],
  paused: false,
};

export const SYMBOL_PATTERN = /^[A-Z]{1,5}(\.[A-Z])?$/;

export function sourceBlocked(source: string, rules: Rules): boolean {
  const s = source.toLowerCase();
  return rules.blocked_sources.some((b) => {
    const x = b.trim().toLowerCase();
    return x.length > 1 && (s.includes(x) || x.includes(s));
  });
}

export function symbolBlocked(symbol: string, rules: Rules): boolean {
  if (rules.blocked_symbols.includes(symbol)) return true;
  return rules.allowed_symbols_only.length > 0 && !rules.allowed_symbols_only.includes(symbol);
}

export interface BuyCheck {
  symbol: string;
  source: string;
  newsUrl: string;
  reason: string;
  price: number;
  cushion: number;
  equity: number;
  /** Account CASH minus buy orders that have not filled yet. Buying power is never read in this project. */
  cashLeft: number;
  /** Value of this stock already held or on order. */
  existingValue: number;
  openedThisRun: number;
  /** Set when one of Karthik's instructions limits the amount. It can only make an order smaller. */
  maxDollars?: number | null;
}

/** Run right before every buy. Returns how many shares are allowed (0 = no trade) and why. */
export function checkBuy(c: BuyCheck, rules: Rules): { qty: number; why: string } {
  const no = (why: string) => ({ qty: 0, why });
  if (rules.paused) return no("buying is paused");
  if (!SYMBOL_PATTERN.test(c.symbol)) return no("not a US stock symbol");
  if (!/^https?:\/\//.test(c.newsUrl)) return no("no news link");
  if (c.reason.trim().length < 20) return no("no proper reason given");
  if (symbolBlocked(c.symbol, rules)) return no("stock is blocked by the rules");
  if (sourceBlocked(c.source, rules)) return no("news source is blocked by the rules");
  if (c.openedThisRun >= rules.max_new_positions_per_run) return no("already at the limit of new positions for this run");
  const numbers = [c.price, c.cushion, c.equity, c.cashLeft, c.existingValue];
  if (!numbers.every(Number.isFinite) || c.price <= 0 || c.equity <= 0) return no("price or account figures unavailable");

  const worstPrice = c.price * Math.max(1, c.cushion);
  const target = Math.floor((c.equity * TARGET_POSITION_PCT) / 100 / c.price);
  const byPosition = Math.floor(((c.equity * rules.max_position_pct) / 100 - c.existingValue) / worstPrice);
  const spendable = c.cashLeft - (c.equity * rules.min_cash_pct) / 100;
  const byCash = Math.floor(spendable / worstPrice);
  const byInstruction = c.maxDollars ? Math.floor(c.maxDollars / worstPrice) : Infinity;
  const qty = Math.min(target, byPosition, byCash, byInstruction);
  if (qty >= 1) return { qty, why: qty < target ? "order made smaller to respect the limits" : "within all limits" };
  if (byInstruction < 1) return no("one share costs more than Karthik's instruction allows");
  if (byCash < 1) return no(`it would break the ${rules.min_cash_pct}% cash reserve`);
  if (byPosition < 1) return no(`it would break the ${rules.max_position_pct}% single-stock limit`);
  return no("one share costs more than the target position size");
}

/** Number of trading days passed since the position was opened. */
export function tradingDaysHeld(openedDay: string, today: string, tradingDays: string[]): number {
  return tradingDays.filter((d) => d > openedDay && d <= today).length;
}

/** Why an open position should be sold now, or null to keep it. */
export function sellReason(p: {
  symbol: string; source: string; slot: string; currentSlot: string;
  daysHeld: number; pctOfEquity: number; closeEverything: string | null;
  review?: { action: "sell" | "hold" | "normal"; why: string };
}, rules: Rules): string | null {
  if (p.closeEverything) return p.closeEverything;
  if (symbolBlocked(p.symbol, rules)) return "This stock is blocked by the current rules.";
  if (sourceBlocked(p.source, rules)) return "The news source behind this trade is blocked by the current rules.";
  if (p.pctOfEquity > rules.max_position_pct) return `It grew above the ${rules.max_position_pct}% single-stock limit.`;
  if (p.daysHeld >= rules.max_hold_trading_days) return `It reached the ${rules.max_hold_trading_days}-trading-day holding limit.`;
  // Karthik's instructions can sell early or skip the planned exit, but never outstay the limits above.
  if (p.review?.action === "sell") return `Karthik's instruction: ${p.review.why}`;
  if (p.review?.action === "hold") return null;
  if (p.slot !== p.currentSlot) return "Planned exit: each position is held for one run only.";
  return null;
}

export function nextTrust(score: number, pnl: number): number {
  const moved = pnl > 0 ? score + TRUST.win : pnl < 0 ? score - TRUST.loss : score;
  return Math.round(Math.min(TRUST.max, Math.max(TRUST.min, moved)) * 1000) / 1000;
}
