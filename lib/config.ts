// All the pilot's fixed settings live here.

export const START_VALUE = 100_000;
export const TRADE_TARGET = 20;
export const FAMILY_COUNT = 14;

/** Last New York trading day of the pilot. Its midnight run sells everything. */
export const LAST_TRADING_DAY = "2026-12-18";

/** Google currently routes gemini-3.5-flash to gemini-3.6-flash automatically. */
export const GEMINI_MODEL = "gemini-3.5-flash";
/** Only used if the main model fails repeatedly, so one Google outage does not stop a run. */
export const GEMINI_FALLBACK_MODEL = "gemini-3.6-flash";
/** US dollars per million tokens, paid tier, checked 16 Dec 2026. Output includes "thinking". */
export const GEMINI_PRICE_PER_MILLION = { input: 0.75, output: 3.75 };

/** PAPER account only. There is deliberately no setting for the live address. */
export const ALPACA_TRADING_URL = "https://paper-api.alpaca.markets";
export const ALPACA_DATA_URL = "https://data.alpaca.markets";

export const TARGET_POSITION_PCT = 8;
export const MIN_PRICE = 5;
export const MAX_CANDIDATES = 40;
export const MAX_SEC_CANDIDATES = 12;
export const NEWS_HOURS = 24;
/** Below this much trading a day (in dollars), a stock counts as too small or hard to trade. */
export const MIN_DAILY_DOLLARS = 10_000_000;
/** The AI must be at least this confident before a stock can be bought. */
export const MIN_CONFIDENCE = 0.6;

/** Prices can move before an order fills, so limits are checked against a slightly higher price. */
export const PRICE_CUSHION_OPEN = 1.02;
export const PRICE_CUSHION_PREOPEN = 1.05;

/** After this many failed runs, an email from Karthik stops blocking purchases and Karthik is asked to resend it. */
export const MAX_EMAIL_TRIES = 2;

export const TRUST = { start: 0.5, min: 0.1, max: 1.0, win: 0.05, loss: 0.1 };

export function env(name: string): string {
  let v = (process.env[name] ?? "").trim();
  if (name === "GMAIL_APP_PASSWORD") v = v.replace(/\s+/g, "");
  if (name === "SUPABASE_URL") v = v.replace(/\/(rest\/v1)?\/?$/, "");
  if (!v) throw new Error(`Setting ${name} is missing`);
  return v;
}

const SECRET_NAMES = [
  "ALPACA_API_KEY_ID", "ALPACA_API_SECRET_KEY", "GEMINI_API_KEY",
  "SUPABASE_SECRET_KEY", "GMAIL_APP_PASSWORD", "CRON_SECRET",
];

/** Error text that is safe to store and show on a public page. */
export function safeError(e: unknown): string {
  let text = e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e);
  for (const n of SECRET_NAMES) {
    const v = process.env[n]?.trim();
    if (v) text = text.split(v).join("[hidden]");
  }
  return text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
    .slice(0, 400);
}
