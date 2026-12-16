import type { Metadata } from "next";
import { History, Instructions, RulesList } from "@/components/rules";
import { NotReady, Section } from "@/components/ui";
import { getRules, getRuns, load } from "@/lib/data";
import { indiaTime } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Rules" };

export default async function RulesPage() {
  const r = await load(() => Promise.all([getRules(), getRuns()]));
  if (!r.ok || !r.data[0].length) return <><h1>Rules</h1><NotReady /></>;
  const [versions, runs] = r.data;
  const now = versions[0];
  const skips = runs.flatMap((x) => x.instruction_skips.map((s) => ({ ...s, at: x.started_at }))).slice(0, 20);
  return (
    <>
      <h1>Rules</h1>
      <p className="lede">Version {now.version}, in force since {indiaTime(now.created_at!)}. Only a verified email from Karthik can change these.</p>
      <Section title="Limits in force" intro="Checked by code before every order."><RulesList r={now} /></Section>
      <Section title="Karthik’s standing instructions" intro="Given in plain words. The AI must follow each one when it buys and sells.">
        <Instructions r={now} />
      </Section>
      <Section title="What can never change" intro="No email can switch these off.">
        <ul className="plain">
          <li>Pretend money only, in a paper-trading account.</li>
          <li>No borrowing, and no selling of shares the pilot does not own.</li>
          <li>Every purchase is tied to one news story, with its link saved.</li>
          <li>Everything is sold by the end of the pilot’s last trading day, 18 December.</li>
        </ul>
      </Section>
      {skips.length > 0 && (
        <Section title="Stocks skipped because of an instruction">
          <ul className="feed panel">{skips.map((s, i) => (
            <li key={i}><strong>{s.symbol}: “{s.instruction}”</strong><p>{s.reason}</p><p className="note">{indiaTime(s.at)}</p></li>
          ))}</ul>
        </Section>
      )}
      <Section title="History" intro="Every change creates a new version. Newest first."><History versions={versions} /></Section>
    </>
  );
}
