// Reads for the dashboard pages. Server only.
import "server-only";
import { LAST_TRADING_DAY, safeError, START_VALUE } from "./config";
import { db, must } from "./db";
import { newYorkDay } from "./format";
import { readLive, type Live } from "./live";
import type { CostRow, EmailRow, Rules, Run, Snapshot, SourceRow, Trade } from "./types";

/** Runs a page's reads; on failure the page shows a plain message instead of crashing. */
export async function load<T>(work: () => Promise<T>): Promise<{ ok: true; data: T } | { ok: false }> {
  try {
    return { ok: true, data: await work() };
  } catch (e) {
    console.error("Dashboard could not read records:", safeError(e));
    return { ok: false };
  }
}

const newest = async <T>(table: string, limit = 500) =>
  (await must(db().from(table).select("*").order("id", { ascending: false }).limit(limit))) as T[];

export const getTrades = () => newest<Trade>("trades");
export const getSnapshots = async () => (await newest<Snapshot>("snapshots")).reverse();
export const getRuns = () => newest<Run>("runs", 60);
export const getRules = () => newest<Rules>("rules", 100);
export const getEmails = () => newest<EmailRow>("emails", 60);
export const getCosts = () => newest<CostRow>("costs");
export const getSources = async () =>
  (await must(db().from("sources").select("*").order("trust_score", { ascending: false }))) as SourceRow[];

export function results(trades: Trade[]) {
  const closed = trades.filter((t) => t.status === "closed");
  const byPnl = [...closed].sort((a, b) => b.pnl! - a.pnl!);
  return {
    closed,
    wins: closed.filter((t) => t.pnl! > 0).length,
    best: byPnl[0] ?? null,
    worst: byPnl.length > 1 ? byPnl.at(-1)! : null,
    holding: trades.filter((t) => t.status === "open" || t.status === "closing"),
    waiting: trades.filter((t) => t.status === "pending" || t.status === "submitting"),
  };
}

let memory: { until: number; value: Promise<Live> } | null = null;

/** Live account figures, at most a minute old, without asking Alpaca on every visit. Null if Alpaca is unreachable. */
export async function getLive(): Promise<Live | null> {
  try {
    if (!memory || memory.until < Date.now()) memory = { until: Date.now() + 60_000, value: readLive() };
    return await memory.value;
  } catch (e) {
    console.error("Live figures unavailable:", safeError(e));
    return null;
  }
}

/** The figures every page shows: live if possible, otherwise from the last saved run. */
export function valueNow(snaps: Snapshot[], live: Live | null) {
  const last = snaps.at(-1) ?? null;
  const equity = live?.equity ?? last?.equity ?? START_VALUE;
  // Without live data, "today" is measured from the last reading on an earlier US date.
  const before = last && snaps.filter((s) => newYorkDay(s.created_at) < newYorkDay(last.created_at)).at(-1);
  const previous = live?.previousClose || before?.equity || START_VALUE;
  const points = snaps.map((s) => ({ t: s.created_at, v: s.equity }));
  if (live && last && live.at > last.created_at) points.push({ t: live.at, v: live.equity });
  return {
    last, equity, cash: live?.cash ?? last?.cash ?? START_VALUE, pnl: equity - START_VALUE, pct: (equity / START_VALUE - 1) * 100,
    today: Math.round((equity - previous) * 100) / 100, at: live?.at ?? last?.created_at ?? null, points,
  };
}

export function statusLine(trades: Trade[], rules: Rules | undefined, runs: Run[]): string {
  const { holding, waiting } = results(trades);
  if (!runs.length) return "The pilot is set up and waiting for its first run.";
  if (newYorkDay(new Date()) > LAST_TRADING_DAY && !holding.length && !waiting.length) {
    return "The pilot has finished trading and everything is back in cash.";
  }
  const held = holding.length ? `holding ${holding.length} stock${holding.length === 1 ? "" : "s"}` : "fully in cash";
  const queue = waiting.length ? `, with ${waiting.length} order${waiting.length === 1 ? "" : "s"} waiting for the market` : "";
  return `${rules?.paused ? "Buying is paused" : "Running on its own"}: ${held}${queue}.`;
}
