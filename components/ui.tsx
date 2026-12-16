import type { ReactNode } from "react";
import { signedMoney, signedPct } from "@/lib/format";

export function Stat({ label, children, note }: { label: string; children: ReactNode; note?: ReactNode }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>{children}</dd>
      {note && <dd className="note">{note}</dd>}
    </div>
  );
}

const tone = (n: number) => (n > 0 ? "up" : n < 0 ? "down" : "");
export const Pnl = ({ value }: { value: number }) => <span className={tone(value)}>{signedMoney(value)}</span>;
export const Pct = ({ value }: { value: number }) => <span className={tone(value)}>{signedPct(value, 2)}</span>;

export function Section({ title, intro, id, children }: { title: string; intro?: string; id?: string; children: ReactNode }) {
  return (
    <section id={id}>
      <h2>{title}</h2>
      {intro && <p className="intro">{intro}</p>}
      {children}
    </section>
  );
}

/** News links come from outside, so only ordinary web addresses are ever made clickable. */
export function NewsLink({ url, children }: { url: string; children: ReactNode }) {
  return /^https?:\/\//.test(url) ? <a href={url} target="_blank" rel="noopener noreferrer nofollow">{children}</a> : <>{children}</>;
}

export const NotReady = () => (
  <p className="empty">The records cannot be read at the moment. If the pilot is still being set up, this page will fill in once the database is connected.</p>
);
