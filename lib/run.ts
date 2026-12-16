// One complete run. Each step is separate: if one fails, it is logged and the next still happens.
import * as alpaca from "./alpaca";
import { env, safeError } from "./config";
import { activeTrades, currentRules, db, must, saveRules } from "./db";
import { newYorkDay, weekday } from "./format";
import { gmail } from "./mail";
import { DEFAULT_RULES } from "./rules";
import { buyStep } from "./steps/buy";
import { emailStep } from "./steps/email";
import { reconcile } from "./steps/reconcile";
import { reportStep } from "./steps/report";
import { sellStep } from "./steps/sell";
import { snapshotStep } from "./steps/snapshot";
import type { Mailer, Run, RunContext, RunKind } from "./types";

const MINUTE = 60_000;

export interface RunResult { status: "ok" | "partial" | "failed" | "skipped"; notes: string[]; errors: string[] }

/** May this run trade now? Evening orders may queue before the open; midnight needs an open market. */
export function marketState(kind: RunKind, today: string, isOpen: boolean, nextOpen: string, isTradingDay: boolean) {
  if (!isTradingDay) return { trade: false, why: `US markets are closed today (${weekday(today)}).` };
  if (isOpen) return { trade: true, why: "" };
  if (kind === "evening" && newYorkDay(nextOpen) === today) return { trade: true, why: "" };
  return { trade: false, why: "the US market is closed right now." };
}

/** Takes the "one run at a time" lock by adding a row to the runs table. */
async function begin(kind: RunKind, slot: string, now: Date): Promise<number | null> {
  // A run that died (Vercel stops it after 5 minutes) must not block the next one for ever.
  await must(
    db().from("runs").update({ status: "failed", finished_at: now.toISOString(), error_text: "The run stopped before finishing." })
      .eq("status", "running").lt("started_at", new Date(now.getTime() - 6 * MINUTE).toISOString()).select("id"),
  );
  // Vercel can occasionally fire the same job twice; the second copy is skipped.
  const twin = await must(
    db().from("runs").select("id").eq("slot", slot).eq("status", "ok")
      .gte("started_at", new Date(now.getTime() - 3 * MINUTE).toISOString()).limit(1),
  );
  if (twin.length) return null;
  const { data, error } = await db().from("runs").insert({ kind, slot, started_at: now.toISOString() }).select("id").single();
  if (error?.code === "23505") return null;
  if (error) throw new Error(`Database: ${error.message}`);
  return (data as Pick<Run, "id">).id;
}

/** One-time instructions such as "sell everything" end once a trading run has really carried them out. */
async function finishOnce(ctx: RunContext, sold: boolean, bought: boolean): Promise<void> {
  const rules = await currentRules();
  const unsold = (await activeTrades()).some((t) => t.status === "open" || t.status === "pending" || t.status === "submitting");
  const done = rules.instructions.filter((i) => i.once && (i.sell_everything
    ? sold && !unsold
    : (i.applies_to === "buy" || (sold && !ctx.reviewFailed)) && (i.applies_to === "sell" || bought)));
  if (!done.length) return;
  await saveRules({ ...rules, instructions: rules.instructions.filter((i) => !done.includes(i)) }, {
    origin: "system", created_at: ctx.now().toISOString(),
    completed_slot: done.some((i) => i.sell_everything) ? ctx.slot : null,
    change_summary: `Carried out and finished: ${done.map((i) => i.text).join("; ")}`,
  });
  ctx.notes.push(`Carried out Karthik's one-time instruction: ${done.map((i) => i.text).join("; ")}`);
}

export async function runPilot(kind: RunKind, deps: { mail?: Mailer; now?: () => Date } = {}): Promise<RunResult> {
  const mail = deps.mail ?? gmail;
  const now = deps.now ?? (() => new Date());
  const today = newYorkDay(now());
  const slot = `${today}-${kind}`;

  let runId: number | null;
  try {
    runId = await begin(kind, slot, now());
  } catch (e) {
    // No database means no records, so no trading at all. Still tell someone.
    const error = safeError(e);
    console.error("Run could not start:", error);
    if (kind === "evening") {
      await mail.send({
        to: env("REPORT_TO"), subject: "Anchorline pilot – the system could not run today",
        text: `The pilot could not reach its database, so it did not trade and cannot give a full report.\n\nTechnical detail: ${error}`,
      }).catch((x) => console.error("Failure notice not sent:", safeError(x)));
    }
    return { status: "failed", notes: [], errors: [error] };
  }
  if (runId === null) return { status: "skipped", notes: ["Another copy of this run is in progress or has just finished."], errors: [] };

  const ctx: RunContext = {
    kind, runId, slot, today, now, mail, deadline: Date.now() + 150_000,
    notes: [], errors: [], noTradeReason: null, newsUntil: null,
    emailCheckedAt: null, instructionSkips: [], karthikWaiting: false, reviewFailed: false,
  };
  const step = async (name: string, work: () => Promise<void>) => {
    try {
      await work();
      return true;
    } catch (e) {
      ctx.errors.push(`${name}: ${safeError(e)}`);
      console.error(`Step failed: ${name}:`, safeError(e));
      return false;
    }
  };

  // Email may use at most 60 seconds of AI time, so trading always gets its turn.
  const runDeadline = ctx.deadline;
  ctx.deadline = Date.now() + 60_000;
  await step("Reading email", () => emailStep(ctx));
  ctx.deadline = runDeadline;

  let tradingDay: boolean | null = null; // null = could not be checked
  let trade = false;
  let marketOpen = false;
  await step("Checking the market", async () => {
    const clock = await alpaca.getClock();
    tradingDay = (await alpaca.getCalendar(today, today)).some((d) => d.date === today);
    marketOpen = clock.is_open;
    const state = marketState(kind, today, clock.is_open, clock.next_open, tradingDay);
    trade = state.trade;
    if (!trade) {
      ctx.noTradeReason = state.why;
      ctx.notes.push(`No trading: ${state.why}`);
    }
  });

  const synced = await step("Checking earlier orders", () => reconcile(ctx));
  if (trade && synced) {
    const sold = await step("Selling", async () => {
      const rules = await currentRules().catch((e) => {
        ctx.errors.push(`Reading the rules: ${safeError(e)}; used the starting rules for selling.`);
        return DEFAULT_RULES;
      });
      await sellStep(ctx, rules, marketOpen);
    });
    const bought = await step("Buying", () => buyStep(ctx, marketOpen));
    await step("Finishing one-time instructions", () => finishOnce(ctx, sold, bought));
  }
  if (trade && !ctx.noTradeReason && ctx.errors.length) ctx.noTradeReason = "a technical problem stopped this run from completing its trades.";
  await step("Saving the snapshot", () => snapshotStep(ctx));
  if (kind === "evening") await step("Sending the report", () => reportStep(ctx, tradingDay));

  const status = ctx.errors.length ? "partial" : "ok";
  await step("Closing the run record", async () => {
    await must(
      db().from("runs").update({
        status, finished_at: now().toISOString(), error_text: ctx.errors.join(" | ") || null,
        notes: ctx.notes, no_trade_reason: ctx.noTradeReason, news_until: ctx.newsUntil,
        email_checked_at: ctx.emailCheckedAt, instruction_skips: ctx.instructionSkips,
      }).eq("id", runId).select("id"),
    );
  });
  return { status, notes: ctx.notes, errors: ctx.errors };
}
