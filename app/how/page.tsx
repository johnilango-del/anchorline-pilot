import type { Metadata } from "next";
import Link from "next/link";
import { Section } from "@/components/ui";
import { MAX_CANDIDATES, MIN_PRICE, TARGET_POSITION_PCT, TRUST } from "@/lib/config";
import { getRules, load } from "@/lib/data";
import { DEFAULT_RULES } from "@/lib/rules";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "How it decides" };

export default async function How() {
  const r = await load(getRules);
  const rules = (r.ok && r.data[0]) || DEFAULT_RULES;
  const example = (c: number, t: number) => (c * t).toFixed(2);
  return (
    <article className="prose">
      <h1>How it decides</h1>
      <p className="lede">The AI suggests. Fixed rules decide what is allowed. Every purchase can be traced back to one news story.</p>

      <Section title="Finding news">
        <p>
          At each run the system collects company news published since the last one, from Alpaca’s news service and from official
          filings with the US regulator (the SEC). It drops round-up articles that name many companies, stocks it already holds,
          stocks under ${MIN_PRICE}, and anything that cannot be traded or has been blocked. Up to {MAX_CANDIDATES} stories go to the AI.
        </p>
      </Section>

      <Section title="Choosing and scoring">
        <p>
          For each story the AI answers buy or skip, says how confident it is from 0 to 1, and gives its reason in plain words. It is
          told to skip news that is vague, old, rumour or opinion, and news the price has already reacted to. It must also skip
          any stock that breaks one of <Link href="/rules">Karthik’s standing instructions</Link>.
        </p>
        <p>Each “buy” then gets a score: the AI’s confidence multiplied by the trust score of the news source. The highest scores come first.</p>
        <div className="panel scroll">
          <table>
            <caption>Example: the more trusted source wins, even with slightly lower confidence</caption>
            <thead><tr><th>Story</th><th className="num">Confidence</th><th className="num">Source trust</th><th className="num">Score</th></tr></thead>
            <tbody>
              <tr><td>Company A</td><td className="num">0.80</td><td className="num">0.60</td><td className="num"><strong>{example(0.8, 0.6)}</strong></td></tr>
              <tr><td>Company B</td><td className="num">0.90</td><td className="num">0.50</td><td className="num">{example(0.9, 0.5)}</td></tr>
            </tbody>
          </table>
        </div>
        <p>A run that buys nothing is a good result when no news is good enough.</p>
      </Section>

      <Section title="The hard limits">
        <p>Ordinary code checks these before every order. The AI has no way to change or skip them.</p>
        <ul className="plain">
          <li>No more than {rules.max_position_pct}% of the portfolio in one stock. A normal purchase is about {TARGET_POSITION_PCT}%.</li>
          <li>At least {rules.min_cash_pct}% of the portfolio stays in cash. If an order would break this, it is made smaller or dropped.</li>
          <li>No borrowing, no betting on falling prices, and pretend money only.</li>
          <li>No more than {rules.max_new_positions_per_run} new stocks in one run.</li>
          <li>Every purchase needs a news link.</li>
          <li>Nothing is held beyond {rules.max_hold_trading_days} trading days. Normally a stock is sold at the very next run.</li>
        </ul>
      </Section>

      <Section title="Learning which sources to trust">
        <p>
          Every news source starts with a trust score of {TRUST.start}. When a trade makes money, its source gains {TRUST.win}. When it
          loses money, the source loses {TRUST.loss}. A trade that breaks even changes nothing. Scores stay between {TRUST.min} and {TRUST.max.toFixed(1)}.
        </p>
        <p>
          Losses count double, so a source has to be right about two times in three to keep its score. The current scores are on{" "}
          <Link href="/karthik#sources">Karthik’s page</Link>.
        </p>
      </Section>

      <Section title="Who can change it">
        <p>
          Only Karthik, by email, and only when Gmail confirms that the message really came from that address. Karthik can change the
          numbers above or give an instruction in plain words, such as “avoid tech stocks” or “sell everything”. The system
          replies to confirm what is now in force. It refuses only requests to use real money or to borrow, and numbers outside a sensible range.
        </p>
      </Section>
    </article>
  );
}
