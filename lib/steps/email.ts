import { env, MAX_EMAIL_TRIES, safeError } from "../config";
import { currentRules, db, must, saveRules } from "../db";
import { applyChanges, extractChanges, isFromControl, type Outcome } from "../emailRules";
import type { EmailRow, InMail, RunContext } from "../types";

export const IGNORED = "ignored – not from Karthik";

function replyText(o: Outcome): string {
  const list = (xs: string[]) => xs.map((x) => `  - ${x}`).join("\n");
  const parts = ["Hello Karthik,"];
  if (o.applied.length) parts.push(`Done. These rule changes are in force from now on:\n${list(o.applied)}`);
  if (o.instructed.length) parts.push(`These instructions are now in force, and the AI must follow them:\n${list(o.instructed)}`);
  if (o.rejected.length) parts.push(`Not applied:\n${list(o.rejected)}`);
  if (!o.applied.length && !o.instructed.length && !o.rejected.length) {
    parts.push("I read your email and found no instruction in it, so nothing was changed.");
  }
  const r = o.next;
  parts.push(
    "Everything now in force:\n" + list([
      `Largest single stock: ${r.max_position_pct}% of the portfolio`,
      `Minimum cash: ${r.min_cash_pct}%`,
      `Longest holding time: ${r.max_hold_trading_days} trading days (normally each position is sold at the next run, well before this limit)`,
      `New positions per run: up to ${r.max_new_positions_per_run}`,
      `Blocked stocks: ${r.blocked_symbols.join(", ") || "none"}`,
      `Only these stocks: ${r.allowed_symbols_only.join(", ") || "no restriction"}`,
      `Blocked news sources: ${r.blocked_sources.join(", ") || "none"}`,
      `Buying: ${r.paused ? "paused" : "active"}`,
      ...r.instructions.map((i) => `Your instruction: ${i.text}`),
    ]),
    "Always true, whatever the instructions: pretend money only, no borrowing, every purchase needs a news story, and everything is sold at the end of the pilot.",
    "To withdraw an instruction, just reply and say so.",
    "Anchorline pilot (automatic reply)",
  );
  return parts.join("\n\n");
}

async function record(now: Date, m: InMail, fromControl: boolean, status: string, detail: string | null, replied = false, attempts = 1) {
  await must(
    db().from("emails").upsert({
      message_id: m.messageId, from_address: m.from.join(", ") || "unknown", subject: m.subject,
      received_at: m.date.toISOString(), processed_at: now.toISOString(),
      from_control_sender: fromControl, status, detail, reply_sent: replied, attempts,
    }, { onConflict: "message_id" }).select("id"),
  );
}

async function handleControlMail(ctx: RunContext, m: InMail, control: string): Promise<void> {
  const current = await currentRules();
  // If an earlier try saved the change but broke off afterwards, only the record and the reply are still missing.
  const saved = await must(db().from("rules").select("change_summary").eq("email_message_id", m.messageId).limit(1));
  const outcome: Outcome = saved.length
    ? { next: current, applied: [saved[0].change_summary], instructed: [], rejected: [], quotes: [] }
    : applyChanges(current, await extractChanges(m, current, ctx.runId, ctx.deadline), m);
  if (outcome.quotes.length) {
    await saveRules(outcome.next, {
      origin: "email", created_at: ctx.now().toISOString(), email_message_id: m.messageId,
      email_date: m.date.toISOString(), email_subject: m.subject, quoted_change: outcome.quotes.join(" / "),
      change_summary: [...outcome.applied, ...outcome.instructed.map((x) => `Instruction: ${x}`)].join("; "),
    });
  }
  const accepted = [...outcome.applied, ...outcome.instructed.map((x) => `Instruction in force: ${x}`)];
  const status = accepted.length ? (outcome.rejected.length ? "partly applied" : "applied")
    : outcome.rejected.length ? "not applied" : "no change requested";
  const detail = [...accepted, ...outcome.rejected.map((x) => `Not applied – ${x}`)].join("; ") || null;
  await record(ctx.now(), m, true, status, detail);
  ctx.notes.push(`Email from Karthik: ${status}${detail ? ` (${detail})` : ""}.`);

  try {
    await ctx.mail.send({
      to: control, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
      text: replyText(outcome), inReplyTo: m.messageId,
    });
    await record(ctx.now(), m, true, status, detail, true);
  } catch (e) {
    ctx.errors.push(`Replying to Karthik: ${safeError(e)}`);
  }
}

/** Enough tries: stop blocking purchases, keep the current rules, and ask Karthik to send it again. */
async function giveUp(ctx: RunContext, m: InMail, control: string, tries: number): Promise<void> {
  const detail = `Could not be processed in ${tries} runs, so it was NOT applied. Trading continues under the current rules, and Karthik was asked to resend it.`;
  await record(ctx.now(), m, true, "could not be applied", detail, false, tries);
  ctx.notes.push(`Karthik's email "${m.subject}" could not be applied after ${tries} tries; carrying on under the current rules.`);
  try {
    await ctx.mail.send({
      to: control, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, inReplyTo: m.messageId,
      text: [
        "Hello Karthik,",
        `I could not apply your email "${m.subject}". I tried in ${tries} runs and could not process it, so nothing in it has been changed.`,
        "The pilot is carrying on under the rules that were already in force.",
        "Please send your request again as a new email in plain words, one request per line. For example:\n  - Avoid tech stocks\n  - Keep at least 20% in cash",
        "Anchorline pilot (automatic reply)",
      ].join("\n\n"),
    });
    await record(ctx.now(), m, true, "could not be applied", detail, true, tries);
  } catch (e) {
    ctx.errors.push(`Asking Karthik to resend an email: ${safeError(e)}`);
  }
}

export async function emailStep(ctx: RunContext): Promise<void> {
  const control = env("CONTROL_SENDER").toLowerCase();
  const mails = await ctx.mail.fetchUnread(control);
  ctx.emailCheckedAt = ctx.now().toISOString();
  if (!mails.length) return;

  const earlier = (await must(
    db().from("emails").select("message_id,status,attempts").in("message_id", mails.map((m) => m.messageId)),
  )) as Pick<EmailRow, "message_id" | "status" | "attempts">[];
  const seenBefore = new Set(earlier.filter((r) => r.status !== "error").map((r) => r.message_id));
  const failedTries = new Map(earlier.filter((r) => r.status === "error").map((r) => [r.message_id, r.attempts]));
  const done: number[] = [];
  for (const m of mails) {
    try {
      if (seenBefore.has(m.messageId) || m.automated) {
        // Already handled, or an automatic message (including our own): nothing to do.
      } else if (isFromControl(m, control)) {
        await handleControlMail(ctx, m, control);
      } else {
        const pretended = m.from.includes(control);
        await record(ctx.now(), m, false, IGNORED, pretended ? "Used Karthik's address, but Gmail could not verify it really came from there." : null);
        ctx.notes.push(`Ignored an email that was not from Karthik${pretended ? " (it used Karthik's address but failed verification)" : ""}.`);
      }
      done.push(m.uid);
    } catch (e) {
      ctx.errors.push(`Handling an email: ${safeError(e)}`);
      const karthik = isFromControl(m, control);
      const tries = (failedTries.get(m.messageId) ?? 0) + 1;
      try {
        if (karthik && tries >= MAX_EMAIL_TRIES) {
          await giveUp(ctx, m, control, tries);
          done.push(m.uid);
          continue;
        }
        await record(ctx.now(), m, karthik, "error", "Could not be processed yet; the next run will try again.", false, tries);
      } catch (x) {
        ctx.errors.push(`Recording an email: ${safeError(x)}`);
      }
      // Left unread on purpose, so the next run tries again. Until then, nothing is bought.
      if (karthik) ctx.karthikWaiting = true;
    }
  }
  await ctx.mail.markRead(done);
}
