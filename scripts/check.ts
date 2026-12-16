// "npm run check": tests every key in .env.local. Places no orders and sends no emails.
import { GoogleGenAI } from "@google/genai";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import * as alpaca from "../lib/alpaca";
import { env, GEMINI_MODEL, safeError, START_VALUE } from "../lib/config";
import { db, must } from "../lib/db";
import { money } from "../lib/format";

let failed = 0;
async function test(name: string, hint: string, work: () => Promise<string>) {
  try {
    console.log(`  OK       ${name}: ${await work()}`);
  } catch (e) {
    failed++;
    console.log(`  PROBLEM  ${name}: ${safeError(e)}\n           What to do: ${hint}`);
  }
}

async function main() {
  console.log("\nChecking your settings (no orders, no emails)...\n");
  await test("Settings", "Open .env.local and fill in the missing value after the = sign.", async () => {
    ["REPORT_TO", "CONTROL_SENDER", "CRON_SECRET"].forEach(env);
    if (env("CRON_SECRET").length < 16) throw new Error("CRON_SECRET is too short; use at least 16 characters");
    return "all filled in";
  });
  await test("Supabase", "Check the two SUPABASE values, and that you ran supabase/schema.sql in the SQL Editor.", async () => {
    for (const t of ["trades", "sources", "rules", "emails", "snapshots", "costs", "runs"]) {
      await must(db().from(t).select("*").limit(1));
    }
    return "connected, all 7 tables found";
  });
  await test("Alpaca", "Use the keys from the PAPER account page in Alpaca, not the live one.", async () => {
    const a = await alpaca.getAccount();
    const n = (await alpaca.getPositions()).length;
    const odd = n > 0 || Math.abs(a.equity - START_VALUE) > 1;
    return `paper account worth ${money(a.equity)}${odd ? ` (note: ${n} positions held; results are measured against ${money(START_VALUE, 0)})` : ""}`;
  });
  await test("Alpaca news", "Usually fixed by the same Alpaca keys.", async () => {
    const news = await alpaca.getNews(new Date(Date.now() - 24 * 3600_000), new Date(), 1);
    return `${news.length} recent stories received`;
  });
  await test("Gemini", "Create a key at aistudio.google.com and paste it after GEMINI_API_KEY=.", async () => {
    const ai = new GoogleGenAI({ apiKey: env("GEMINI_API_KEY") });
    const r = await ai.models.generateContent({ model: GEMINI_MODEL, contents: "Reply with the single word: ready" });
    return `${GEMINI_MODEL} answered "${r.text?.trim()}"`;
  });
  const auth = () => ({ user: env("GMAIL_ADDRESS"), pass: env("GMAIL_APP_PASSWORD") });
  await test("Gmail reading", "Use a 16-letter app password, not your normal password (2-Step Verification must be on).", async () => {
    const c = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, logger: false, auth: auth() });
    await c.connect();
    await c.logout();
    return "signed in";
  });
  await test("Gmail sending", "Same app password as above.", async () => {
    await nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: auth() }).verify();
    return "signed in";
  });
  console.log(failed ? `\n${failed} problem(s) to fix, then run this again.\n` : "\nEverything works. You are ready to deploy.\n");
  process.exit(failed ? 1 : 0);
}
main();
