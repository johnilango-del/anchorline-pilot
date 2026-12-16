// Matches our records with what actually happened at Alpaca (orders can fill hours after a run ends).
import * as alpaca from "../alpaca";
import { safeError, TRUST } from "../config";
import { activeTrades, db, must, trustScores, updateTrade } from "../db";
import { sleep } from "../http";
import { nextTrust } from "../rules";
import type { RunContext, SourceRow, Trade } from "../types";

const ENDED = new Set(["filled", "canceled", "expired", "rejected", "replaced"]);

async function checkEntry(t: Trade): Promise<void> {
  const order = t.entry_order_id
    ? await alpaca.getOrder(t.entry_order_id)
    : await alpaca.getOrderByClientId(t.entry_client_id);
  if (!order) return updateTrade(t.id, { status: "failed", note: "The buy order never reached Alpaca." });
  const filled = Number(order.filled_qty);
  if (ENDED.has(order.status)) {
    if (filled > 0) {
      return updateTrade(t.id, {
        status: "open", entry_order_id: order.id, qty: filled,
        entry_price: Number(order.filled_avg_price), entry_time: order.filled_at ?? new Date().toISOString(),
      });
    }
    return updateTrade(t.id, {
      status: "cancelled", entry_order_id: order.id,
      note: `The buy order ended without buying anything (${order.status}).`,
    });
  }
  if (t.status === "submitting") await updateTrade(t.id, { status: "pending", entry_order_id: order.id });
}

async function checkExit(t: Trade, now: Date): Promise<void> {
  const order = t.exit_order_id
    ? await alpaca.getOrder(t.exit_order_id)
    : await alpaca.getOrderByClientId(t.exit_client_id!);
  const retry = { status: "open" as const, exit_order_id: null, exit_client_id: null };
  if (!order) return updateTrade(t.id, { ...retry, note: "The sell order never reached Alpaca; trying again." });
  if (!ENDED.has(order.status)) {
    if (!t.exit_order_id) await updateTrade(t.id, { exit_order_id: order.id });
    return;
  }
  const filled = Number(order.filled_qty);
  const exitQty = t.exit_qty + filled;
  const exitValue = t.exit_value + filled * Number(order.filled_avg_price ?? 0);
  if (exitQty < t.qty) {
    return updateTrade(t.id, {
      ...retry, exit_qty: exitQty, exit_value: exitValue,
      note: `The sell order ended early (${order.status}); the rest will be sold next.`,
    });
  }
  const cost = t.entry_price! * t.qty;
  const pnl = Math.round((exitValue - cost) * 100) / 100;
  await updateTrade(t.id, {
    status: "closed", exit_order_id: order.id, exit_qty: exitQty, exit_value: exitValue,
    exit_price: exitValue / exitQty, exit_time: order.filled_at ?? now.toISOString(),
    closed_at: now.toISOString(), pnl, pnl_pct: (pnl / cost) * 100, note: null,
  });
}

/** Learning: each completed trade moves the trust score of its news source once. */
async function applyTrust(ctx: RunContext): Promise<void> {
  const waiting = (await must(
    db().from("trades").select("*").eq("status", "closed").eq("trust_applied", false).order("id", { ascending: true }),
  )) as Trade[];
  if (!waiting.length) return;
  const scores = await trustScores();
  for (const t of waiting) {
    const s: SourceRow = scores.get(t.news_source) ?? { name: t.news_source, trust_score: TRUST.start, wins: 0, losses: 0 };
    const pnl = t.pnl ?? 0;
    const next: SourceRow = {
      name: s.name, trust_score: nextTrust(s.trust_score, pnl),
      wins: s.wins + (pnl > 0 ? 1 : 0), losses: s.losses + (pnl < 0 ? 1 : 0),
    };
    // Mark first: if the run dies in between, a score is missed rather than counted twice.
    await updateTrade(t.id, { trust_applied: true, trust_after: next.trust_score });
    await must(db().from("sources").upsert({ ...next, updated_at: new Date().toISOString() }).select("name"));
    scores.set(s.name, next);
    ctx.notes.push(
      `${t.symbol} ${pnl === 0 ? "broke even" : `closed with a ${pnl > 0 ? "profit" : "loss"} of $${Math.abs(pnl).toFixed(2)}`}; ${s.name} trust is now ${next.trust_score}.`,
    );
  }
}

/** Checks every unfinished order. With waitMs, keeps checking until all are filled or time is up. */
export async function reconcile(ctx: RunContext, waitMs = 0): Promise<void> {
  const until = Date.now() + waitMs;
  const problems = new Map<string, string>();
  for (;;) {
    problems.clear();
    for (const t of (await activeTrades()).filter((x) => x.status !== "open")) {
      try {
        await (t.status === "closing" ? checkExit(t, ctx.now()) : checkEntry(t));
      } catch (e) {
        problems.set(t.symbol, safeError(e));
      }
    }
    const left = (await activeTrades()).some((t) => t.status !== "open");
    if (!left || Date.now() >= until) break;
    await sleep(3000);
  }
  for (const [symbol, p] of problems) ctx.errors.push(`Checking the ${symbol} order: ${p}`);
  await applyTrust(ctx);
}
