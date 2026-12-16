import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { NotReady, Pct, Pnl, Section } from "@/components/ui";
import { ValueChart } from "@/components/ValueChart";
import { FAMILY_COUNT, START_VALUE } from "@/lib/config";
import { getLive, getRules, getRuns, getSnapshots, getTrades, load, results, statusLine, valueNow } from "@/lib/data";
import { indiaTime, money } from "@/lib/format";

export const dynamic = "force-dynamic";

const STEPS = [
  ["Read the news", "Twice a day it collects new US company news and official company filings."],
  ["Choose with a reason", "The AI picks only stocks with a specific, confirmed event behind them, and follows Karthik’s instructions."],
  ["Check the limits", "Code checks every order against fixed limits. The AI cannot change or skip them."],
  ["Sell, learn and report", "Positions are normally sold at the next run. Results adjust how far each news source is trusted, and a report goes out daily."],
];

export default async function Home() {
  const r = await load(() => Promise.all([getTrades(), getSnapshots(), getRules(), getRuns(), getLive()]));
  const view = r.ok ? (() => {
    const [trades, snaps, rules, runs, live] = r.data;
    return { now: valueNow(snaps, live), status: statusLine(trades, rules[0], runs), done: results(trades).closed.length };
  })() : null;

  return (
    <>
      <AutoRefresh />
      <h1>Can an AI trade the news, safely and on its own?</h1>
      <p className="lede">
        From 17 to 20 December 2026, Anchorline Capital is letting a system trade US stocks by itself, with $100,000 of pretend
        money at real prices. It buys only on specific company news and within strict limits.
      </p>

      {view ? (
        <section className="portfolio" aria-label="Portfolio now">
          <div className="figures">
            <p className="label">Portfolio value</p>
            <p className="big">{money(view.now.equity)}</p>
            <dl>
              <div><dt>Since the {money(START_VALUE, 0)} start</dt><dd><Pnl value={view.now.pnl} /> (<Pct value={view.now.pct} />)</dd></div>
              <div><dt>Today’s change</dt><dd><Pnl value={view.now.today} /></dd></div>
            </dl>
            <p className="note">{view.status}</p>
            <p className="note">{view.now.at ? `Last updated ${indiaTime(view.now.at)}` : "Waiting for the first run"}</p>
          </div>
          <ValueChart compact label="Portfolio value" start={START_VALUE} points={view.now.points} />
        </section>
      ) : <NotReady />}

      <Section title="Three views">
        <ul className="views">
          <li><Link href="/karthik"><strong>Karthik</strong><span>Every trade and its reason, open positions, emails, source scores and costs.</span><em>{view ? `${view.done} completed trades` : ""}</em></Link></li>
          <li><Link href="/family"><strong>A client family</strong><span>What the pilot means for one of the {FAMILY_COUNT} families.</span><em>{view ? `One share: ${money(view.now.equity / FAMILY_COUNT)}` : ""}</em></Link></li>
          <li><Link href="/owner"><strong>Mr Anand</strong><span>The result so far on a single page.</span><em>{view ? <>Result: <Pct value={view.now.pct} /></> : ""}</em></Link></li>
        </ul>
      </Section>

      <Section title="How it works">
        <ol className="steps">{STEPS.map(([t, d]) => <li key={t}><strong>{t}</strong><p>{d}</p></li>)}</ol>
        <p><Link href="/how">Read how it decides in detail</Link></p>
      </Section>
    </>
  );
}
