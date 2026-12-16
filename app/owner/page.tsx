import type { Metadata } from "next";
import { NotReady, Pct, Pnl, Stat } from "@/components/ui";
import { START_VALUE, TRADE_TARGET } from "@/lib/config";
import { getLive, getRules, getRuns, getSnapshots, getTrades, load, results, statusLine, valueNow } from "@/lib/data";
import { indiaTime, money } from "@/lib/format";
import type { Trade } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Mr Anand’s summary" };

const One = ({ t }: { t: Trade | null }) =>
  t ? <>{t.symbol} <Pnl value={t.pnl!} /></> : <>None yet</>;

export default async function Owner() {
  const r = await load(() => Promise.all([getTrades(), getSnapshots(), getRules(), getRuns(), getLive()]));
  if (!r.ok) return <><h1>Mr Anand’s summary</h1><NotReady /></>;
  const [trades, snaps, rules, runs, live] = r.data;
  const now = valueNow(snaps, live);
  const { closed, wins, best, worst } = results(trades);
  return (
    <>
      <h1>Mr Anand’s summary</h1>
      <p className="lede">{statusLine(trades, rules[0], runs)}</p>
      <dl className="stats three">
        <Stat label="Value now" note={`Started with ${money(START_VALUE, 0)}`}>{money(now.equity)}</Stat>
        <Stat label="Profit or loss" note={<Pnl value={now.pnl} />}><Pct value={now.pct} /></Stat>
        <Stat label="Completed trades" note={`Target: ${TRADE_TARGET}`}>{closed.length}</Stat>
        <Stat label="Trades that made money" note={closed.length ? `${wins} of ${closed.length}` : undefined}>
          {closed.length ? `${Math.round((wins / closed.length) * 100)}%` : "None yet"}
        </Stat>
        <Stat label="Best trade"><One t={best} /></Stat>
        <Stat label="Worst trade"><One t={worst} /></Stat>
      </dl>
      {now.at && <p className="note">Last updated {indiaTime(now.at)}</p>}
    </>
  );
}
