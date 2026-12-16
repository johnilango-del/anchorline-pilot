import { indiaClock, indiaTime } from "@/lib/format";
import type { Run } from "@/lib/types";

const STATUS: Record<Run["status"], string> = {
  ok: "Completed", partial: "Completed with problems", failed: "Failed", running: "In progress",
};
export const RUN_NAME = { evening: "Evening run", midnight: "Midnight run" } as const;

export function RunList({ runs }: { runs: Run[] }) {
  return (
    <ul className="feed panel">
      {runs.map((r) => (
        <li key={r.id}>
          <strong>{RUN_NAME[r.kind]}: <span className={r.status === "ok" ? "up" : r.status === "running" ? "" : "down"}>{STATUS[r.status]}</span></strong>
          <p className="note">
            {indiaTime(r.started_at)}
            {r.finished_at ? `, finished ${indiaClock(r.finished_at)}` : ""}
          </p>
          {r.error_text && <p className="down">Problem: {r.error_text}</p>}
          {r.notes.length > 0 && (
            <details>
              <summary>What it did</summary>
              <ul className="notes">{r.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}
