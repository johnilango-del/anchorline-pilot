import type { Metadata } from "next";
import { RUN_NAME, RunList } from "@/components/runs";
import { NotReady, Section, Stat } from "@/components/ui";
import { getLive, getRuns, load } from "@/lib/data";
import { indiaClock, indiaTime } from "@/lib/format";
import { schedule } from "@/lib/live";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "System health" };

export default async function Health() {
  const r = await load(() => Promise.all([getRuns(), getLive()]));
  if (!r.ok) return <><h1>System health</h1><NotReady /></>;
  const [runs, live] = r.data;
  const due = schedule(new Date(), runs);
  const missed = due.filter((d) => d.state === "missed");
  const last = runs.find((x) => x.status !== "running");
  const email = runs.find((x) => x.email_checked_at)?.email_checked_at;
  const headline = !runs.length ? "Set up and waiting for its first run."
    : missed.length ? "A scheduled run did not happen."
    : last?.status === "failed" ? "The last run failed."
    : last?.status === "partial" ? "The last run finished, but with problems."
    : !live ? "The last run completed, but Alpaca could not be reached just now."
    : "Everything is working.";
  return (
    <>
      <h1>System health</h1>
      <p className="lede">{headline}</p>
      {missed.map((d) => (
        <p key={d.kind} className="callout down">
          The {RUN_NAME[d.kind].toLowerCase()} due from {indiaTime(d.missedAt!)} has not been recorded. It can be started by hand in Vercel: Settings, Cron Jobs, Run.
        </p>
      ))}
      <dl className="stats four">
        <Stat label="US market" note={live ? (live.market.isOpen ? `Closes ${indiaTime(live.market.nextClose)}` : `Opens ${indiaTime(live.market.nextOpen)}`) : "Alpaca could not be reached"}>
          {live ? (live.market.isOpen ? "Open" : "Closed") : "Unknown"}
        </Stat>
        <Stat label="Last email check" note="The inbox is read at the start of every run">{email ? indiaTime(email) : "Not yet"}</Stat>
        {due.map((d) => (
          <Stat key={d.kind} label={`Next ${RUN_NAME[d.kind].toLowerCase()}`} note={d.state === "due now" ? "Due now" : `Starts by ${indiaClock(d.to)}`}>
            {indiaTime(d.from)}
          </Stat>
        ))}
      </dl>
      <p className="note">Runs happen every day, including weekends. The hosting service starts each one at some point within the hour.</p>
      <Section title="Every run" intro="Newest first.">
        {runs.length ? <RunList runs={runs} /> : <p className="empty">The first run has not happened yet.</p>}
      </Section>
    </>
  );
}
