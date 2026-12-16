import { env, LAST_TRADING_DAY, START_VALUE, TRADE_TARGET } from "../config";
import { currentRules, db, must, trustScores } from "../db";
import { indiaDay, indiaTime, isoDayIn, money, signedMoney, signedPct, weekday } from "../format";
import type { EmailRow, Run, RunContext, Rules, Snapshot, Trade } from "../types";

const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

interface Line { text: string; detail?: string; link?: { label: string; url: string } }
interface Section { title: string; lines: Line[] }

function render(intro: string, sections: Section[]): { text: string; html: string } {
  const text = [
    intro,
    ...sections.map((s) => `${s.title.toUpperCase()}\n` + s.lines.map((l) =>
      [`- ${l.text}`, l.detail && `  ${l.detail}`, l.link && `  ${l.link.label}: ${l.link.url}`].filter(Boolean).join("\n")).join("\n")),
    "Pretend money in an Alpaca paper account. This report was written automatically.",
  ].join("\n\n");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#16222e;max-width:640px">
<p style="font-size:16px">${esc(intro)}</p>
${sections.map((s) => `<h2 style="font-size:16px;margin:24px 0 6px;border-bottom:1px solid #d5dce2;padding-bottom:4px">${esc(s.title)}</h2>
<ul style="margin:0;padding-left:18px">${s.lines.map((l) => `<li style="margin:6px 0">${esc(l.text)}${l.detail ? `<br><span style="color:#52616e">${esc(l.detail)}</span>` : ""}${l.link ? `<br><a href="${esc(l.link.url)}">${esc(l.link.label)}</a>` : ""}</li>`).join("")}</ul>`).join("\n")}
<p style="color:#52616e;font-size:13px;margin-top:28px">Pretend money in an Alpaca paper account. This report was written automatically.</p></div>`;
  return { text, html };
}

/** Why nothing was traded, in words. */
export function quietReason(o: { today: string; tradingDay: boolean | null; runReasons: string[] }): string {
  if (o.tradingDay === null) return "the state of the US market could not be checked, so the system stayed out.";
  if (!o.tradingDay) {
    const day = weekday(o.today);
    const why = day === "Saturday" || day === "Sunday" ? `US markets are closed on ${day}s` : "US markets are closed today for a holiday";
    return o.today > LAST_TRADING_DAY ? `${why}, and the pilot's trading window has ended.` : `${why}.`;
  }
  return o.runReasons.at(-1) ?? "no news met the bar.";
}

export async function buildReport(ctx: RunContext, tradingDay: boolean | null) {
  const now = ctx.now();
  const last = await must(
    db().from("runs").select("report_sent_at").not("report_sent_at", "is", null).order("id", { ascending: false }).limit(1),
  );
  const since: string = last[0]?.report_sent_at ?? "2000-01-01T00:00:00Z";
  const dayStart = new Date(`${isoDayIn(now, "Asia/Kolkata")}T00:00:00+05:30`).toISOString();

  const [bought, closed, allClosed, active, emails, ruleRows, snaps, costs, runs, scores, rules] = (await Promise.all([
    must(db().from("trades").select("*").gt("created_at", since).order("id", { ascending: true })),
    must(db().from("trades").select("*").gt("closed_at", since).order("id", { ascending: true })),
    must(db().from("trades").select("id,pnl").eq("status", "closed")),
    must(db().from("trades").select("*").in("status", ["open", "closing"]).order("id", { ascending: true })),
    must(db().from("emails").select("*").gt("processed_at", since).order("id", { ascending: true })),
    must(db().from("rules").select("*").eq("origin", "email").gt("created_at", since).order("id", { ascending: true })),
    must(db().from("snapshots").select("*").order("id", { ascending: false }).limit(1)),
    must(db().from("costs").select("est_cost_usd").gte("created_at", dayStart)),
    must(db().from("runs").select("*").gt("started_at", since).neq("id", ctx.runId).order("id", { ascending: true })),
    trustScores(),
    currentRules(),
  ])) as [Trade[], Trade[], Pick<Trade, "id" | "pnl">[], Trade[], EmailRow[], Rules[], Snapshot[], { est_cost_usd: number }[], Run[], Awaited<ReturnType<typeof trustScores>>, Rules];

  const realBuys = bought.filter((t) => t.status !== "failed" && t.status !== "cancelled");
  const snap = snaps[0];
  const fresh = snap && now.getTime() - new Date(snap.created_at).getTime() < 3600_000;
  const pnl = snap ? snap.equity - START_VALUE : 0;
  const price = (t: Trade) => (t.entry_price ? money(t.entry_price) : `about ${money(t.est_price)}`);
  const sections: Section[] = [];

  const selling = active.filter((t) => t.status === "closing");
  const traded = realBuys.length > 0 || closed.length > 0 || selling.length > 0;
  const runReasons = [...runs.map((r) => r.no_trade_reason), ctx.noTradeReason].filter((x): x is string => !!x);

  if (!traded) {
    sections.push({ title: "Trading", lines: [{ text: `Nothing was traded since the last report: ${quietReason({ today: ctx.today, tradingDay, runReasons })}` }] });
  } else {
    sections.push({
      title: "Bought since the last report",
      lines: realBuys.length ? realBuys.map((t) => ({
        text: `${t.symbol}: ${t.qty} shares at ${price(t)}${["pending", "submitting"].includes(t.status) ? " (ordered, waiting for the US market to open)" : ""}`,
        detail: t.reason, link: { label: `${t.news_source}: ${t.news_headline}`, url: t.news_url },
      })) : [{ text: `Nothing was bought: ${quietReason({ today: ctx.today, tradingDay, runReasons })}` }],
    });
    sections.push({
      title: "Sold since the last report",
      lines: [
        ...closed.map((t) => ({
          text: `${t.symbol}: ${t.qty} shares bought at ${price(t)}, sold at ${money(t.exit_price!)}. Result ${signedMoney(t.pnl!)} (${signedPct(t.pnl_pct!)})`,
          detail: `Sold because: ${t.exit_reason} Bought because: ${t.reason}`,
          link: { label: `${t.news_source}: ${t.news_headline}`, url: t.news_url },
        })),
        ...selling.map((t) => ({ text: `${t.symbol}: ${t.qty} shares, sell order placed and waiting to complete`, detail: `Sold because: ${t.exit_reason}` })),
        ...(closed.length || selling.length ? [] : [{ text: "Nothing was sold." }]),
      ],
    });
  }

  const net = allClosed.reduce((a, t) => a + (t.pnl ?? 0), 0);
  const wins = allClosed.filter((t) => (t.pnl ?? 0) > 0).length;
  sections.push({
    title: "Progress",
    lines: [
      { text: `Completed trades so far: ${allClosed.length}, against a target of ${TRADE_TARGET}${allClosed.length ? ` (${wins} made money; combined result ${signedMoney(net)})` : ""}` },
      snap
        ? { text: `Portfolio value: ${money(snap.equity)}, which is ${signedMoney(pnl)} (${signedPct((pnl / START_VALUE) * 100)}) against the ${money(START_VALUE, 0)} start${fresh ? "" : `. This figure is from ${indiaTime(snap.created_at)} because today's could not be read`}` }
        : { text: "Portfolio value: not available yet." },
      ...(snap ? [{ text: `Cash: ${money(snap.cash)} (${((snap.cash / snap.equity) * 100).toFixed(0)}% of the portfolio)` }] : []),
      ...active.filter((t) => t.status === "open").map((t) => ({ text: `Still holding ${t.symbol}: ${t.qty} shares bought at ${price(t)}` })),
    ],
  });

  const moved = [...new Set(closed.map((t) => t.news_source))];
  if (moved.length) {
    sections.push({
      title: "What the system learned",
      lines: moved.map((name) => {
        const s = scores.get(name);
        const mine = closed.filter((t) => t.news_source === name);
        const before = mine[0].trust_at_entry;
        return { text: `${name}: trust score ${s?.trust_score ?? before} (was ${before} when these trades were chosen) after ${mine.filter((t) => t.pnl! > 0).length} gains and ${mine.filter((t) => t.pnl! < 0).length} losses` };
      }),
    });
  }

  const skips = [...runs.flatMap((r) => r.instruction_skips ?? []), ...ctx.instructionSkips];
  if (rules.instructions.length || skips.length) {
    sections.push({
      title: "Karthik's standing instructions",
      lines: [
        ...rules.instructions.map((i) => ({ text: i.text, detail: `From "${i.email_subject}"` })),
        ...skips.map((s) => ({ text: `${s.symbol} was skipped because of "${s.instruction}"`, detail: s.reason })),
      ],
    });
  }

  const ignored = emails.filter((e) => e.status.startsWith("ignored"));
  const notApplied = emails.filter((e) => e.from_control_sender && e.status !== "applied");
  sections.push({
    title: "Rules and emails",
    lines: [
      ...(ruleRows.length
        ? ruleRows.map((r) => ({ text: `Applied: ${r.change_summary}`, detail: `From "${r.email_subject}": "${r.quoted_change}"` }))
        : [{ text: "No rule changes were made." }]),
      ...notApplied.map((e) => ({ text: `Karthik's email "${e.subject}": ${e.status}`, detail: e.detail ?? undefined })),
      ...ignored.map((e) => ({ text: `Ignored email from ${e.from_address}: "${e.subject}"`, detail: e.detail ?? undefined })),
      ...(rules.paused ? [{ text: "Buying is currently PAUSED on Karthik's instruction." }] : []),
    ],
  });
  sections.push({
    title: "Running cost today",
    lines: [{ text: `AI: ${money(costs.reduce((a, c) => a + c.est_cost_usd, 0), 4)} (estimate at Google's paid rates). Hosting, database, broker and email: free.` }],
  });

  const problems = [...runs.filter((r) => r.error_text).map((r) => `${r.kind} run, ${indiaTime(r.started_at)}: ${r.error_text}`), ...ctx.errors];
  const abandoned = bought.filter((t) => t.status === "failed" || t.status === "cancelled");
  if (problems.length || abandoned.length) {
    sections.push({
      title: "Needs attention",
      lines: [
        ...problems.map((p) => ({ text: p })),
        ...abandoned.map((t) => ({ text: `The ${t.symbol} order was not completed. ${t.note ?? ""}` })),
      ],
    });
  }

  const intro = snap
    ? `The pilot is worth ${money(snap.equity)} (${signedMoney(pnl)}). Since the last report it bought ${realBuys.length} and completed ${closed.length} trade${closed.length === 1 ? "" : "s"}.`
    : "Here is today's update on the pilot.";
  return { subject: `Anchorline pilot – daily report – ${indiaDay(now)}`, ...render(intro, sections) };
}

export async function reportStep(ctx: RunContext, tradingDay: boolean | null): Promise<void> {
  const report = await buildReport(ctx, tradingDay);
  await ctx.mail.send({ to: env("REPORT_TO"), ...report });
  await must(db().from("runs").update({ report_sent_at: ctx.now().toISOString() }).eq("id", ctx.runId).select("id"));
  ctx.notes.push("Daily report emailed.");
}
