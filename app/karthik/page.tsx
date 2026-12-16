import type { Metadata } from "next";
import Link from "next/link";
import { History, Instructions, RulesList } from "@/components/rules";
import { RunList } from "@/components/runs";
import { NewsLink, NotReady, Pct, Pnl, Section, Stat } from "@/components/ui";
import { ValueChart } from "@/components/ValueChart";
import { START_VALUE, TRADE_TARGET } from "@/lib/config";
import {
  getCosts, getEmails, getLive, getRules, getRuns, getSnapshots, getSources, getTrades, load, results, statusLine, valueNow,
} from "@/lib/data";
import { indiaDay, indiaTime, maskEmail, money } from "@/lib/format";
import type { CostRow, Trade } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Karthik’s view" };

interface Activity { key: string; time: string; side: "Buy" | "Sell"; t: Trade; qty: number; price: number | null; state?: string; pnl?: number; why: string }

/** One line per order: each trade is a buy and, later, a sell. */
function activity(trades: Trade[]): Activity[] {
  return trades.flatMap((t) => {
    const failed = t.status === "failed" || t.status === "cancelled";
    const waiting = t.status === "pending" || t.status === "submitting";
    const rows: Activity[] = [{
      key: `b${t.id}`, time: t.entry_time ?? t.created_at, side: "Buy", t, qty: t.qty, price: t.entry_price, why: t.reason,
      state: failed ? "Not completed" : waiting ? "Waiting for the market" : undefined,
    }];
    if (t.status === "closed" || t.status === "closing") {
      rows.push({
        key: `s${t.id}`, time: t.exit_time ?? t.exit_ordered_at ?? t.created_at, side: "Sell", t, qty: t.qty, price: t.exit_price,
        why: t.exit_reason ?? "", pnl: t.status === "closed" ? t.pnl! : undefined,
        state: t.status === "closing" ? "Waiting for the market" : undefined,
      });
    }
    return rows;
  }).sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());
}

function costByDay(costs: CostRow[]) {
  const days = new Map<string, { calls: number; input: number; output: number; usd: number }>();
  for (const c of costs) {
    const d = indiaDay(c.created_at);
    const x = days.get(d) ?? { calls: 0, input: 0, output: 0, usd: 0 };
    days.set(d, { calls: x.calls + 1, input: x.input + c.input_tokens, output: x.output + c.output_tokens, usd: x.usd + c.est_cost_usd });
  }
  return [...days];
}

export default async function Karthik() {
  const r = await load(() => Promise.all([
    getTrades(), getSnapshots(), getRuns(), getRules(), getEmails(), getCosts(), getSources(), getLive(),
  ]));
  if (!r.ok) return <><h1>Karthik’s view</h1><NotReady /></>;
  const [trades, snaps, runs, rules, emails, costs, sources, live] = r.data;
  const now = valueNow(snaps, live);
  const { closed, wins } = results(trades);
  const rows = activity(trades);
  const positions = now.last?.positions ?? [];
  const changes = rules.filter((x) => x.origin === "email");

  return (
    <>
      <h1>Karthik’s view</h1>
      <p className="lede">{statusLine(trades, rules[0], runs)}</p>
      <dl className="stats four">
        <Stat label="Portfolio value" note={now.at ? `Last updated ${indiaTime(now.at)}` : "Before the first run"}>{money(now.equity)}</Stat>
        <Stat label="Profit or loss" note={<Pct value={now.pct} />}><Pnl value={now.pnl} /></Stat>
        <Stat label="Cash" note={`${((now.cash / now.equity) * 100).toFixed(0)}% of the portfolio`}>{money(now.cash)}</Stat>
        <Stat label="Completed trades" note={`Target ${TRADE_TARGET}${closed.length ? `; ${wins} made money` : ""}`}>{closed.length}</Stat>
      </dl>

      <Section title="Portfolio value">
        <ValueChart label="Portfolio value" start={START_VALUE} points={now.points} />
      </Section>

      <Section title="Open positions" intro={now.last ? `As recorded at the end of the last run, ${indiaTime(now.last.created_at)}.` : undefined}>
        {positions.length ? (
          <div className="panel scroll">
            <table className="stack">
              <thead><tr><th>Stock</th><th className="num">Shares</th><th className="num">Paid</th><th className="num">Price</th><th className="num">Value</th><th className="num">Share of portfolio</th><th className="num">P/L so far</th></tr></thead>
              <tbody>{positions.map((p) => (
                <tr key={p.symbol}>
                  <td><strong>{p.symbol}</strong></td><td className="num" data-label="Shares">{p.qty}</td><td className="num" data-label="Paid">{money(p.avg_price)}</td><td className="num" data-label="Price">{money(p.price)}</td>
                  <td className="num" data-label="Value">{money(p.value)}</td><td className="num" data-label="Share of portfolio">{((p.value / now.last!.equity) * 100).toFixed(1)}%</td><td className="num" data-label="P/L so far"><Pnl value={p.pnl} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="empty">No open positions.</p>}
      </Section>

      <Section title="Every trade" intro="Newest first. Each purchase is tied to one news story and is sold at a later run.">
        {rows.length ? (
          <div className="panel scroll">
            <table className="stack">
              <thead><tr><th>Time</th><th>Stock</th><th>Side</th><th className="num">Shares</th><th className="num">Price</th><th className="num">P/L</th><th>Reason and news</th></tr></thead>
              <tbody>{rows.map((a) => (
                <tr key={a.key} className={a.state === "Not completed" ? "void" : undefined}>
                  <td className="keep">{indiaTime(a.time)}</td>
                  <td><strong>{a.t.symbol}</strong></td>
                  <td>{a.side}</td>
                  <td className="num" data-label="Shares">{a.qty}</td>
                  <td className="num" data-label="Price">{a.price ? money(a.price) : a.state}</td>
                  <td className="num" data-label="P/L">{a.pnl === undefined ? "–" : <Pnl value={a.pnl} />}</td>
                  <td className="why">
                    {a.why}
                    {a.state === "Not completed" && a.t.note && <span className="note">{a.t.note}</span>}
                    <NewsLink url={a.t.news_url}>{a.t.news_headline}</NewsLink>
                    <span className="note">{a.t.news_source}{a.side === "Buy" ? `, AI confidence ${Math.round(a.t.confidence * 100)}%, source trust ${a.t.trust_at_entry}` : ""}</span>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="empty">No trades yet.</p>}
      </Section>

      <Section id="sources" title="News source trust" intro="Every source starts at 0.5. A trade that makes money adds 0.05; a loss takes away 0.1. Higher-scoring sources are ranked first.">
        <div className="panel scroll">
          <table>
            <thead><tr><th>Source</th><th className="num">Trust</th><th className="num">Gains</th><th className="num">Losses</th></tr></thead>
            <tbody>{sources.map((s) => <tr key={s.name}><td>{s.name}</td><td className="num"><strong>{s.trust_score.toFixed(2)}</strong></td><td className="num">{s.wins}</td><td className="num">{s.losses}</td></tr>)}</tbody>
          </table>
        </div>
      </Section>

      <Section title="Rules in force" intro={rules[0] ? `Version ${rules[0].version}.` : undefined}>
        {rules[0] ? <RulesList r={rules[0]} /> : <p className="empty">No rules found.</p>}
        <h3>Standing instructions</h3>
        {rules[0] && <Instructions r={rules[0]} />}
        <h3>Latest changes</h3>
        {changes.length ? <History versions={changes.slice(0, 3)} /> : <p className="empty">No changes so far. The starting rules apply.</p>}
        <p><Link href="/rules">See the full history</Link></p>
      </Section>

      <Section title="Emails received" intro="Only verified emails from Karthik can change a rule. The subjects of other people’s emails are hidden because this page is public.">
        {emails.length ? (
          <ul className="feed panel">{emails.map((e) => (
            <li key={e.id}>
              <strong>{e.from_control_sender ? `Karthik: ${e.subject}` : maskEmail(e.from_address)}</strong>
              <p>{e.status[0].toUpperCase() + e.status.slice(1)}{e.detail ? `. ${e.detail}` : ""}</p>
              <p className="note">{e.received_at ? indiaTime(e.received_at) : ""}{e.reply_sent ? ", reply sent" : ""}</p>
            </li>
          ))}</ul>
        ) : <p className="empty">No emails yet.</p>}
      </Section>

      <Section title="Cost per day" intro="AI cost is an estimate at Google’s paid rates. Hosting, database, broker and email are free.">
        {costs.length ? (
          <div className="panel scroll">
            <table>
              <thead><tr><th>Day</th><th className="num">AI calls</th><th className="num">Tokens in</th><th className="num">Tokens out</th><th className="num">Cost</th></tr></thead>
              <tbody>{costByDay(costs).map(([d, c]) => (
                <tr key={d}><td className="keep">{d}</td><td className="num">{c.calls}</td><td className="num">{c.input.toLocaleString("en-US")}</td><td className="num">{c.output.toLocaleString("en-US")}</td><td className="num">{money(c.usd, 4)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="empty">No costs yet.</p>}
      </Section>

      <Section title="Last run">
        {runs.length ? <RunList runs={runs.slice(0, 1)} /> : <p className="empty">The first run has not happened yet.</p>}
        <p><Link href="/health">See system health</Link></p>
      </Section>
    </>
  );
}
