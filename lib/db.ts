import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./config";
import type { Rules, SourceRow, Trade } from "./types";

let client: SupabaseClient | null = null;

export function db(): SupabaseClient {
  client ??= createClient(env("SUPABASE_URL"), env("SUPABASE_SECRET_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (url: RequestInfo | URL, init?: RequestInit) =>
        fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(15_000) }),
    },
  });
  return client;
}

/** Throws on a database error so that nothing carries on with missing records. */
export async function must<T>(
  q: PromiseLike<{ data: T; error: { message: string } | null }>,
): Promise<NonNullable<T>> {
  const { data, error } = await q;
  if (error) throw new Error(`Database: ${error.message}`);
  return data as NonNullable<T>;
}

export async function currentRules(): Promise<Rules> {
  const rows = await must(db().from("rules").select("*").order("id", { ascending: false }).limit(1));
  if (!rows.length) throw new Error("Database: no rules found. Was schema.sql run?");
  return rows[0] as Rules;
}

/** Saves a new numbered version of the rules. The unique version number stops two writers clashing. */
export async function saveRules(
  r: Rules,
  meta: Partial<Pick<Rules, "email_message_id" | "email_date" | "email_subject" | "quoted_change" | "completed_slot">> &
    { origin: "email" | "system"; change_summary: string; created_at: string },
): Promise<void> {
  await must(
    db().from("rules").insert({
      version: r.version + 1, instructions: r.instructions,
      max_position_pct: r.max_position_pct, min_cash_pct: r.min_cash_pct,
      max_hold_trading_days: r.max_hold_trading_days, max_new_positions_per_run: r.max_new_positions_per_run,
      blocked_symbols: r.blocked_symbols, allowed_symbols_only: r.allowed_symbols_only,
      blocked_sources: r.blocked_sources, paused: r.paused, ...meta,
    }).select("id"),
  );
}

export const ACTIVE = ["submitting", "pending", "open", "closing"];

export async function activeTrades(): Promise<Trade[]> {
  return (await must(db().from("trades").select("*").in("status", ACTIVE).order("id", { ascending: true }))) as Trade[];
}

export async function updateTrade(id: number, patch: Partial<Trade>): Promise<void> {
  await must(db().from("trades").update(patch).eq("id", id).select("id"));
}

export async function trustScores(): Promise<Map<string, SourceRow>> {
  const rows = (await must(db().from("sources").select("*"))) as SourceRow[];
  return new Map(rows.map((r) => [r.name, r]));
}
