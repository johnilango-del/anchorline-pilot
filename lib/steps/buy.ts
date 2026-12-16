import * as alpaca from "../alpaca";
import { MIN_CONFIDENCE, PRICE_CUSHION_OPEN, PRICE_CUSHION_PREOPEN, safeError, TRUST } from "../config";
import { activeTrades, currentRules, db, must, trustScores, updateTrade } from "../db";
import { brokenInstructions, decide, rank, topRejected } from "../decide";
import { gatherCandidates } from "../news";
import { checkBuy } from "../rules";
import type { RunContext, Trade } from "../types";
import { reconcile } from "./reconcile";
import { isFinalSale } from "./sell";

const HOUR = 3600_000;

const total = (xs: { value: number }[]) => xs.reduce((a, x) => a + x.value, 0);

export async function buyStep(ctx: RunContext, marketOpen: boolean): Promise<void> {
  const quiet = (why: string) => {
    ctx.noTradeReason = why;
    ctx.notes.push(`No buying: ${why}`);
  };
  if (isFinalSale(ctx)) return quiet("the pilot's trading window has ended, so no new positions are opened.");
  // If the rules cannot be read, this throws and nothing is bought.
  const rules = await currentRules();
  if (ctx.karthikWaiting) return quiet("an email from Karthik could not be read yet, so nothing is bought until it has been.");
  const soldAll = await must(db().from("rules").select("id").eq("completed_slot", ctx.slot).limit(1));
  if (rules.instructions.some((i) => i.sell_everything) || soldAll.length) {
    return quiet("Karthik asked to sell everything, so nothing is bought in this run.");
  }
  if (rules.paused) return quiet("buying is paused by Karthik's instruction.");

  const thisSlot = (await must(db().from("trades").select("*").eq("slot", ctx.slot))) as Trade[];
  let opened = thisSlot.filter((t) => t.status !== "failed" && t.status !== "cancelled").length;
  if (opened >= rules.max_new_positions_per_run) return quiet("the limit of new positions for this run is already used.");

  const startAccount = await alpaca.getAccount();
  if (startAccount.blocked) throw new Error("Alpaca has blocked trading on this account");

  const now = ctx.now();
  const recent = (await must(
    db().from("trades").select("*").gte("created_at", new Date(now.getTime() - 5 * 24 * HOUR).toISOString()),
  )) as Trade[];
  const excludeSymbols = new Set([
    ...(await alpaca.getPositions()).map((p) => p.symbol),
    ...(await alpaca.getOpenOrders()).map((o) => o.symbol),
    ...(await activeTrades()).map((t) => t.symbol),
    ...thisSlot.map((t) => t.symbol),
    // Sold in the last hour: do not buy straight back.
    ...recent
      .filter((t) => t.exit_ordered_at && now.getTime() - new Date(t.exit_ordered_at).getTime() < HOUR)
      .map((t) => t.symbol),
  ]);
  const scores = await trustScores();
  const trust = (s: string) => scores.get(s)?.trust_score ?? TRUST.start;

  const boughtAt = new Map(recent.sort((a, b) => a.id - b.id).map((t) => [t.symbol, t.created_at]));
  const { candidates, found, withEvent, warnings } = await gatherCandidates({
    now, today: ctx.today, rules, excludeSymbols, usedUrls: new Set(recent.map((t) => t.news_url)), boughtAt,
  });
  ctx.notes.push(...warnings, `Found news on ${found} stocks; the best ${candidates.length} went to the AI, ${withEvent} of them with a clear company event.`);
  if (!candidates.length) {
    ctx.newsUntil = now.toISOString();
    return quiet("no usable company news was found in the last 24 hours.");
  }

  const instructions = rules.instructions.filter((i) => i.applies_to !== "sell");
  const decisions = await decide(candidates, now, ctx.runId, ctx.deadline, instructions, {
    holding: (await activeTrades()).filter((t) => t.status !== "closing").map((t) => t.symbol),
    bought_today: recent.filter((t) => t.trading_day === ctx.today && !["failed", "cancelled"].includes(t.status)).map((t) => t.symbol),
  });
  const broken = brokenInstructions(decisions, candidates, instructions);
  ctx.instructionSkips = [...broken.values()];
  if (broken.size) ctx.notes.push(`Skipped because of Karthik's instructions: ${ctx.instructionSkips.map((s) => s.symbol).join(", ")}.`);
  const picks = rank(decisions, candidates, trust, broken);
  ctx.notes.push(`The AI found ${picks.length} worth buying (confidence of at least ${MIN_CONFIDENCE}).`, ...topRejected(decisions, candidates, picks));
  ctx.newsUntil = now.toISOString();
  if (!picks.length) return quiet(broken.size ? "no news met the bar and Karthik's instructions." : "no news met the bar.");

  const cushion = marketOpen ? PRICE_CUSHION_OPEN : PRICE_CUSHION_PREOPEN;
  const estimates = new Map(candidates.map((c) => [c.symbol, c.price]));
  for (const t of await activeTrades()) estimates.set(t.symbol, t.est_price);
  let spentThisRun = 0;
  let placed = 0;
  const refused: string[] = [];

  for (const p of picks) {
    if (opened >= rules.max_new_positions_per_run) break;
    const c = p.candidate;
    try {
      // Fresh figures before every single order. Orders are read first, so one that fills
      // in between is counted twice (safe) rather than missed.
      const orders = await alpaca.getOpenOrders();
      const positions = await alpaca.getPositions();
      const account = await alpaca.getAccount();
      const unfilled = orders.filter((o) => o.side === "buy").map((o) => ({
        symbol: o.symbol,
        value: (Number(o.qty) - Number(o.filled_qty)) * (estimates.get(o.symbol) ?? NaN) * cushion,
      }));
      const check = checkBuy({
        symbol: c.symbol, source: c.source, newsUrl: c.url, reason: p.reason, price: c.price, cushion,
        equity: account.equity,
        // Two independent views of the cash left; the lower one wins.
        cashLeft: Math.min(account.cash - total(unfilled), startAccount.cash - spentThisRun),
        existingValue:
          total(unfilled.filter((o) => o.symbol === c.symbol)) +
          Number(positions.find((x) => x.symbol === c.symbol)?.market_value ?? 0),
        openedThisRun: opened, maxDollars: p.maxDollars,
      }, rules);
      if (check.qty < 1) {
        refused.push(`${c.symbol} (${check.why})`);
        continue;
      }

      // Record first, order second: an order can never exist without its reason and news link.
      const clientId = `anchorline-buy-${ctx.slot}-${c.symbol}`;
      const [row] = await must(
        db().from("trades").insert({
          created_at: ctx.now().toISOString(), run_id: ctx.runId, slot: ctx.slot, trading_day: ctx.today, symbol: c.symbol,
          qty: check.qty, est_price: c.price, news_url: c.url, news_headline: c.headline,
          news_source: c.source, news_published_at: c.published_at, reason: p.reason,
          confidence: p.confidence, trust_at_entry: p.trust, entry_client_id: clientId,
        }).select("id"),
      );
      opened++;
      spentThisRun += check.qty * c.price * cushion;
      try {
        const order = await alpaca.submitMarketOrder({ symbol: c.symbol, qty: check.qty, side: "buy", clientId });
        await updateTrade(row.id, { status: "pending", entry_order_id: order.id });
        placed++;
      } catch (e) {
        if (e instanceof alpaca.AlpacaError && e.status < 500) {
          await updateTrade(row.id, { status: "failed", note: safeError(e) });
          opened--;
        }
        throw e;
      }
    } catch (e) {
      ctx.errors.push(`Buying ${c.symbol}: ${safeError(e)}`);
    }
  }
  if (refused.length) ctx.notes.push(`The safety rules stopped: ${refused.join("; ")}.`);
  if (!placed) return quiet(refused.length ? "the safety rules did not allow the AI's ideas." : "no buy order could be placed.");
  ctx.notes.push(`Placed ${placed} buy order${placed === 1 ? "" : "s"}${marketOpen ? "" : ", waiting for the market to open"}.`);
  if (marketOpen) await reconcile(ctx, 25_000);
}
