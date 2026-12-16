// Figures for the dashboard that are fresher than the last saved run.
import * as alpaca from "./alpaca";
import type { Run, RunKind } from "./types";

export interface Live {
  at: string;
  equity: number;
  cash: number;
  previousClose: number;
  market: { isOpen: boolean; nextOpen: string; nextClose: string };
}

/** Account value and market status straight from Alpaca. Read only. */
export async function readLive(): Promise<Live> {
  const [account, clock] = await Promise.race([
    Promise.all([alpaca.getAccount(), alpaca.getClock()]),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Alpaca took too long")), 6_000)),
  ]);
  return {
    at: new Date().toISOString(), equity: account.equity, cash: account.cash, previousClose: account.previousClose,
    market: { isOpen: clock.is_open, nextOpen: clock.next_open, nextClose: clock.next_close },
  };
}

const HOUR = 3600_000;
const START_HOUR_UTC: Record<RunKind, number> = { evening: 13, midnight: 19 };

export interface Due { kind: RunKind; from: string; to: string; state: "scheduled" | "due now" | "missed" ; missedAt?: string }

/** When each run is next expected, and whether the last expected one really happened. */
export function schedule(now: Date, runs: Pick<Run, "kind" | "started_at">[]): Due[] {
  return (["evening", "midnight"] as const).map((kind) => {
    const last = new Date(now);
    last.setUTCHours(START_HOUR_UTC[kind], 0, 0, 0);
    if (last > now) last.setTime(last.getTime() - 24 * HOUR);
    const ran = runs.some((r) => r.kind === kind && new Date(r.started_at) >= last);
    const wasLive = runs.some((r) => new Date(r.started_at) < last);
    const late = now.getTime() - last.getTime() > 70 * 60_000;
    const start = !ran && !late ? last : new Date(last.getTime() + 24 * HOUR);
    return {
      kind, from: start.toISOString(), to: new Date(start.getTime() + 59 * 60_000).toISOString(),
      state: !ran && !late ? "due now" as const : !ran && wasLive ? "missed" as const : "scheduled" as const,
      missedAt: last.toISOString(),
    };
  }).sort((a, b) => a.from.localeCompare(b.from));
}
