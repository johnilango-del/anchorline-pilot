import type { Metadata } from "next";
import { NewsLink, NotReady, Pct, Pnl, Section, Stat } from "@/components/ui";
import { ValueChart } from "@/components/ValueChart";
import { FAMILY_COUNT, START_VALUE } from "@/lib/config";
import { getLive, getSnapshots, getTrades, load, results, valueNow } from "@/lib/data";
import { indiaTime, money } from "@/lib/format";
import type { Trade } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Family view" };

function story(t: Trade) {
  const buy = `${t.symbol} shares`;
  if (t.status === "closed") {
    return <>Bought and later sold {buy}. Your share of the result: <Pnl value={t.pnl! / FAMILY_COUNT} />.</>;
  }
  if (t.status === "pending" || t.status === "submitting") return <>Ordered {buy}. The order completes when the US market opens.</>;
  return <>Bought {buy}, which the pilot still holds.</>;
}

export default async function Family() {
  const r = await load(() => Promise.all([getTrades(), getSnapshots(), getLive()]));
  if (!r.ok) return <><h1>One family’s share</h1><NotReady /></>;
  const [trades, snaps, live] = r.data;
  const now = valueNow(snaps, live);
  const { closed, holding } = results(trades);
  const start = START_VALUE / FAMILY_COUNT;
  const recent = trades.filter((t) => t.status !== "failed" && t.status !== "cancelled").slice(0, 12);
  return (
    <>
      <h1>One family’s share</h1>
      <p className="callout">Each of the 14 families is assumed to hold an equal 1/14 share of the pilot portfolio.</p>
      <dl className="stats three">
        <Stat label="Your share is worth" note={`Started at ${money(start)}`}>{money(now.equity / FAMILY_COUNT)}</Stat>
        <Stat label="Profit or loss" note={<Pct value={now.pct} />}><Pnl value={now.pnl / FAMILY_COUNT} /></Stat>
        <Stat label="Completed trades" note={holding.length ? `${holding.length} still held` : "Nothing held right now"}>{closed.length}</Stat>
      </dl>
      {now.at && <p className="note">Last updated {indiaTime(now.at)}</p>}
      <Section title="How your share has moved">
        <ValueChart label="Value of one family's share" start={start} points={now.points.map((p) => ({ t: p.t, v: p.v / FAMILY_COUNT }))} />
      </Section>
      <Section title="Recent trades">
        {recent.length ? (
          <ul className="feed panel">
            {recent.map((t) => (
              <li key={t.id}>
                <strong>{story(t)}</strong>
                <p>{t.reason}</p>
                <p className="note">{indiaTime(t.created_at)} · <NewsLink url={t.news_url}>Read the news story</NewsLink></p>
              </li>
            ))}
          </ul>
        ) : <p className="empty">No trades yet. The pilot only buys when a specific news event gives a good reason.</p>}
      </Section>
    </>
  );
}
