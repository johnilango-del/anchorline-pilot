import { Stat } from "@/components/ui";
import { indiaTime } from "@/lib/format";
import type { Rules } from "@/lib/types";

const none = (xs: string[], word = "None") => (xs.length ? xs.join(", ") : word);

export function RulesList({ r }: { r: Rules }) {
  return (
    <dl className="stats four">
      <Stat label="Largest single stock">{r.max_position_pct}%</Stat>
      <Stat label="Minimum cash">{r.min_cash_pct}%</Stat>
      <Stat label="Longest holding time">{r.max_hold_trading_days} trading days</Stat>
      <Stat label="New positions per run">Up to {r.max_new_positions_per_run}</Stat>
      <Stat label="Buying">{r.paused ? "Paused" : "Active"}</Stat>
      <Stat label="Blocked stocks">{none(r.blocked_symbols)}</Stat>
      <Stat label="Only these stocks">{none(r.allowed_symbols_only, "No restriction")}</Stat>
      <Stat label="Blocked news sources">{none(r.blocked_sources)}</Stat>
    </dl>
  );
}

export function Instructions({ r }: { r: Rules }) {
  if (!r.instructions.length) return <p className="empty">No standing instructions at the moment.</p>;
  return (
    <ul className="feed panel">
      {r.instructions.map((i) => (
        <li key={i.id}>
          <strong>{i.text}</strong>
          <p>“{i.quote}”</p>
          <p className="note">
            From “{i.email_subject}”, sent {indiaTime(i.email_date)}. {i.once ? "To be carried out once, at the next trading run." : "Stays in force until Karthik withdraws it."}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function History({ versions }: { versions: Rules[] }) {
  return (
    <ul className="feed panel">
      {versions.map((v) => (
        <li key={v.version}>
          <strong>Version {v.version}: {v.change_summary}</strong>
          {v.quoted_change && <p>“{v.quoted_change}”</p>}
          <p className="note">
            {v.origin === "email" ? `From Karthik’s email “${v.email_subject}”, sent ${indiaTime(v.email_date!)}. In force from ${indiaTime(v.created_at!)}`
              : v.origin === "system" ? `Recorded by the system, ${indiaTime(v.created_at!)}` : `Set up ${indiaTime(v.created_at!)}`}
          </p>
        </li>
      ))}
    </ul>
  );
}
