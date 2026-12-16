import * as alpaca from "../alpaca";
import { START_VALUE } from "../config";
import { db, must } from "../db";
import type { RunContext } from "../types";

export async function snapshotStep(ctx: RunContext): Promise<void> {
  const [account, positions] = await Promise.all([alpaca.getAccount(), alpaca.getPositions()]);
  const list = positions.map((p) => ({
    symbol: p.symbol, qty: Number(p.qty), avg_price: Number(p.avg_entry_price),
    price: Number(p.current_price), value: Number(p.market_value), pnl: Number(p.unrealized_pl),
  }));
  await must(
    db().from("snapshots").insert({
      created_at: ctx.now().toISOString(), run_id: ctx.runId, equity: account.equity, cash: account.cash,
      positions_value: list.reduce((a, p) => a + p.value, 0),
      total_pnl: Math.round((account.equity - START_VALUE) * 100) / 100, positions: list,
    }).select("id"),
  );
}
