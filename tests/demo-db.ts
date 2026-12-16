// Plays through the pilot with pretend data, then serves that database so the pages can be looked at.
// Use: npx tsx tests/demo-db.ts   then   SUPABASE_URL=http://localhost:54399 SUPABASE_SECRET_KEY=x npm run dev
import { runPilot } from "../lib/run";
import { FakeMail, makeDb, setEnv, World } from "./fakes";

async function main() {
  setEnv();
  const database = await makeDb();
  const w = new World(database);
  globalThis.fetch = w.fetch as typeof fetch;
  const mail = new FakeMail();
  const days: ["evening" | "midnight", string, string][] = [
    ["midnight", "2026-12-16T19:30:00Z", "ACME BOLT CRUX DELL EAST FERN"],
    ["evening", "2026-12-17T13:20:00Z", "GULF HALO IRIS JADE KITE"],
    ["midnight", "2026-12-17T19:20:00Z", "LUNA MOSS NOVA OPAL PINE"],
  ];
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const [, , names] of days) for (const s of names.split(" ")) w.prices[s] = 20 + Math.round(random() * 20000) / 100;
  w.buyAll();
  const trades = w.gemini;
  w.gemini = (kind, input) => kind === "trades" ? trades(kind, input) : kind === "holdings" ? { positions: [] } : {
    changes: [{ field: "min_cash_pct", number_value: 15, list_value: null, boolean_value: null, quote: "keep at least 15% in cash" }],
    instructions: [
      { text: "Avoid airline stocks", quote: "avoid airlines", applies_to: "both", once: false, sell_everything: false, conflict: "none", support: "full" },
      { text: "Borrow money to buy more", quote: "borrow a little if it helps", applies_to: "buy", once: false, sell_everything: false, conflict: "needs_borrowing", support: "full" },
    ], cancel_instructions: [],
  };
  mail.add("Please keep at least 15% in cash, and avoid airlines. You may borrow a little if it helps.", { subject: "A small change" });
  mail.add("Buy more!", { from: ["someone.else@example.com"], subject: "SECRET SUBJECT" });
  for (const [i, [kind, at, names]] of days.entries()) {
    for (const s of Object.keys(w.prices)) w.prices[s] = Math.round(w.prices[s] * (0.975 + random() * 0.055) * 100) / 100;
    w.go(at);
    w.news = names.split(" ").map((s) => w.article(s, i));
    const r = await runPilot(kind, { mail, now: () => w.now });
    console.log(kind, r.status, r.errors);
  }
  database.listen(54399);
  console.log("demo database ready");
}
main();
