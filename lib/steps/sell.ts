import * as alpaca from "../alpaca";
import { LAST_TRADING_DAY, safeError } from "../config";
import { activeTrades, updateTrade } from "../db";
import { reviewHoldings, type Review } from "../decide";
import { sellReason, tradingDaysHeld } from "../rules";
import type { Rules, RunContext } from "../types";
import { reconcile } from "./reconcile";

export const isFinalSale = (ctx: Pick<RunContext, "kind" | "today">) =>
  ctx.today > LAST_TRADING_DAY || (ctx.today === LAST_TRADING_DAY && ctx.kind === "midnight");

export async function sellStep(ctx: RunContext, rules: Rules, marketOpen: boolean): Promise<void> {
  const sellAll = rules.instructions.find((i) => i.sell_everything);
  const closeEverything = isFinalSale(ctx) ? "End of the pilot window: every position is sold."
    : sellAll ? `Karthik's instruction: ${sellAll.text}` : null;

  // A buy from an earlier run that still has not filled is stale: withdraw it.
  const stale = (await activeTrades()).filter(
    (t) => t.status === "pending" && t.entry_order_id && (closeEverything || t.slot !== ctx.slot),
  );
  for (const t of stale) {
    try {
      await alpaca.cancelOrder(t.entry_order_id!);
      ctx.notes.push(`Withdrew the unfilled buy order for ${t.symbol}.`);
    } catch (e) {
      ctx.errors.push(`Withdrawing the ${t.symbol} order: ${safeError(e)}`);
    }
  }
  if (stale.length) await reconcile(ctx, 6000);

  const trades = (await activeTrades()).filter((t) => t.status === "open");
  const positions = new Map((await alpaca.getPositions()).map((p) => [p.symbol, p]));
  const account = await alpaca.getAccount();
  const firstDay = trades.reduce((d, t) => (t.trading_day < d ? t.trading_day : d), ctx.today);
  const tradingDays = trades.length ? (await alpaca.getCalendar(firstDay, ctx.today)).map((d) => d.date) : [];

  // Let Karthik's instructions decide about stocks already held. If the AI cannot be reached,
  // the normal schedule applies.
  let reviews = new Map<string, Review>();
  const selling = rules.instructions.filter((i) => i.applies_to !== "buy" && !i.sell_everything);
  if (selling.length && trades.length && !closeEverything) {
    try {
      const price = (s: string) => (positions.has(s) ? Number(positions.get(s)!.current_price) : null);
      reviews = await reviewHoldings(trades, price, selling, ctx.now(), ctx.runId, Math.min(ctx.deadline, Date.now() + 40_000));
    } catch (e) {
      ctx.reviewFailed = true;
      ctx.errors.push(`Applying Karthik's instructions to holdings: ${safeError(e)}; the normal selling schedule was used`);
    }
  }

  let sold = 0;
  for (const t of trades) {
    try {
      const p = positions.get(t.symbol);
      const reason = sellReason({
        symbol: t.symbol, source: t.news_source, slot: t.slot, currentSlot: ctx.slot, closeEverything,
        review: reviews.get(t.symbol),
        daysHeld: tradingDaysHeld(t.trading_day, ctx.today, tradingDays),
        pctOfEquity: p && account.equity > 0 ? (Number(p.market_value) / account.equity) * 100 : 0,
      }, rules);
      if (!reason) {
        const r = reviews.get(t.symbol);
        if (r?.action === "hold") ctx.notes.push(`Kept ${t.symbol} on Karthik's instruction: ${r.why}`);
        continue;
      }

      // Never sell more than we really hold, so a short position is impossible.
      const held = p ? Math.floor(Number(p.qty_available ?? p.qty)) : 0;
      const qty = Math.min(t.qty - t.exit_qty, held);
      if (qty < 1) {
        ctx.errors.push(`${t.symbol}: our records show ${t.qty - t.exit_qty} shares but Alpaca has ${held} free to sell. Nothing was sold.`);
        continue;
      }
      const attempt = t.sell_attempts + 1;
      const clientId = `anchorline-sell-${t.id}-${attempt}`;
      await updateTrade(t.id, {
        status: "closing", sell_attempts: attempt, exit_client_id: clientId, exit_order_id: null,
        exit_reason: reason, exit_ordered_at: ctx.now().toISOString(),
      });
      try {
        const order = await alpaca.submitMarketOrder({ symbol: t.symbol, qty, side: "sell", clientId });
        await updateTrade(t.id, { exit_order_id: order.id });
        sold++;
      } catch (e) {
        // A clear refusal means it is still open. Anything unclear is settled by the next order check.
        if (e instanceof alpaca.AlpacaError && e.status < 500) {
          await updateTrade(t.id, { status: "open", exit_client_id: null, note: safeError(e) });
        }
        throw e;
      }
    } catch (e) {
      ctx.errors.push(`Selling ${t.symbol}: ${safeError(e)}`);
    }
  }

  if (closeEverything) {
    // Safety net: anything in the account that our records do not know about is closed too.
    const known = new Set(trades.map((t) => t.symbol));
    for (const p of positions.values()) {
      const qty = Math.floor(Number(p.qty_available ?? p.qty));
      if (known.has(p.symbol) || qty < 1) continue;
      try {
        await alpaca.submitMarketOrder({
          symbol: p.symbol, qty, side: "sell", clientId: `anchorline-sweep-${ctx.slot}-${p.symbol}`,
        });
        ctx.notes.push(`Closed ${p.symbol}, a position that was not in the pilot's records.`);
      } catch (e) {
        ctx.errors.push(`Closing ${p.symbol}: ${safeError(e)}`);
      }
    }
  }
  if (sold) ctx.notes.push(`Placed ${sold} sell order${sold === 1 ? "" : "s"}${marketOpen ? "" : ", waiting for the market to open"}.`);
  if (sold && marketOpen) await reconcile(ctx, 40_000);
}
