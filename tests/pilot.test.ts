import assert from "node:assert/strict";
import { test } from "node:test";
import { handleCron } from "../lib/cron";
import { env } from "../lib/config";
import { applyChanges, isAuthentic, newText, type Extracted } from "../lib/emailRules";
import { parseFeed } from "../lib/edgar";
import { parseMail } from "../lib/mail";
import { checkBuy, DEFAULT_RULES, nextTrust, type BuyCheck } from "../lib/rules";
import { runPilot } from "../lib/run";
import { readLive, schedule } from "../lib/live";
import { isFund, scoreStory } from "../lib/score";
import type { InMail } from "../lib/types";
import { FakeMail, GOOD_AUTH, makeDb, setEnv, World } from "./fakes";

setEnv();
const quietConsole = () => { console.error = () => {}; };
quietConsole();

async function setup() {
  const database = await makeDb();
  const w = new World(database);
  globalThis.fetch = w.fetch as typeof fetch;
  const mail = new FakeMail();
  const run = (kind: "evening" | "midnight", at: string) => {
    w.go(at);
    return runPilot(kind, { mail, now: () => w.now });
  };
  return { w, mail, database, run };
}
const stocks = (w: World, names: string, price = 100) => names.split(" ").forEach((s) => { w.prices[s] = price; });

const base: BuyCheck = {
  symbol: "AAA", source: "Benzinga", newsUrl: "https://x.com/a", reason: "A specific confirmed event happened.",
  price: 100, cushion: 1, equity: 100_000, cashLeft: 100_000, existingValue: 0, openedThisRun: 0,
};

test("hard rules: size, 10% cap, cash reserve, news link, pause, blocks", () => {
  const r = DEFAULT_RULES;
  assert.equal(checkBuy(base, r).qty, 80);
  assert.equal(checkBuy({ ...base, existingValue: 5000 }, r).qty, 50);
  assert.equal(checkBuy({ ...base, existingValue: 10_000 }, r).qty, 0);
  assert.equal(checkBuy({ ...base, cashLeft: 13_000 }, r).qty, 30);
  assert.equal(checkBuy({ ...base, cashLeft: 10_050 }, r).qty, 0);
  assert.equal(checkBuy({ ...base, cashLeft: -500 }, r).qty, 0);
  assert.equal(checkBuy({ ...base, newsUrl: "" }, r).qty, 0);
  assert.equal(checkBuy({ ...base, reason: "" }, r).qty, 0);
  assert.equal(checkBuy({ ...base, cashLeft: NaN }, r).qty, 0);
  assert.equal(checkBuy({ ...base, openedThisRun: 6 }, r).qty, 0);
  assert.equal(checkBuy({ ...base, symbol: "BTC/USD" }, r).qty, 0);
  assert.equal(checkBuy(base, { ...r, paused: true }).qty, 0);
  assert.equal(checkBuy(base, { ...r, blocked_symbols: ["AAA"] }).qty, 0);
  assert.equal(checkBuy(base, { ...r, allowed_symbols_only: ["BBB"] }).qty, 0);
  assert.equal(checkBuy(base, { ...r, blocked_sources: ["benzinga"] }).qty, 0);
  assert.equal(checkBuy(base, { ...r, max_position_pct: 5 }).qty, 50);
});

test("trust scores stay between 0.1 and 1.0", () => {
  assert.equal(nextTrust(0.5, 10), 0.55);
  assert.equal(nextTrust(0.5, -10), 0.4);
  assert.equal(nextTrust(0.98, 1), 1);
  assert.equal(nextTrust(0.15, -1), 0.1);
  assert.equal(nextTrust(0.5, 0), 0.5);
});

test("email sender check cannot be fooled", () => {
  const me = "squad_1@pg27.mesaschool.co";
  assert.ok(isAuthentic(GOOD_AUTH, me));
  assert.ok(isAuthentic("mx.google.com; spf=pass (x) smtp.mailfrom=john@pg27.mesaschool.co", me));
  assert.ok(isAuthentic("mx.google.com; dkim=pass header.i=@mesaschool.co header.s=a", me));
  assert.ok(!isAuthentic(null, me));
  assert.ok(!isAuthentic("mx.google.com; dkim=fail header.i=@pg27.mesaschool.co; spf=softfail smtp.mailfrom=squad_1@pg27.mesaschool.co", me));
  assert.ok(!isAuthentic("mx.google.com; dkim=pass header.i=@evil.com; spf=pass smtp.mailfrom=a@evil.com", me), "other domain");
  assert.ok(!isAuthentic("mx.google.com; dkim=pass header.i=@co", me), "top-level domain is not a parent");
  assert.ok(!isAuthentic("evil.com; dkim=pass header.i=@pg27.mesaschool.co", me), "not added by Gmail");
  assert.ok(!isAuthentic('mx.google.com; spf=pass smtp.mailfrom="x; dkim=pass header.i=@pg27.mesaschool.co"@evil.com', me), "injected in quotes");
  assert.ok(!isAuthentic("mx.google.com; spf=fail (; dkim=pass header.i=@pg27.mesaschool.co ) smtp.mailfrom=a@evil.com", me), "injected in comment");
});

test("real email parsing: top header wins, double From refused, own mail recognised", async () => {
  const mk = (head: string) => parseMail(1, Buffer.from(`${head}\r\nSubject: Hi\r\nMessage-ID: <a@b>\r\n\r\nSet cash to 20%\r\n`));
  const a = await mk("Authentication-Results: mx.google.com;\r\n       dkim=fail header.i=@pg27.mesaschool.co\r\nAuthentication-Results: mx.google.com; dkim=pass header.i=@pg27.mesaschool.co\r\nFrom: K <Squad_1@pg27.mesaschool.co>");
  assert.deepEqual(a.from, ["squad_1@pg27.mesaschool.co"]);
  assert.ok(a.authResults?.includes("dkim=fail") && !a.authResults.includes("dkim=pass"));
  assert.equal(a.text.trim(), "Set cash to 20%");
  assert.deepEqual((await mk("From: squad_1@pg27.mesaschool.co\r\nFrom: evil@evil.com")).from, []);
  assert.ok((await mk("From: pilot@gmail.com\r\nX-Anchorline-Pilot: 1")).automated);
});

test("rule changes: limits enforced, quotes checked, quoted reports dropped", () => {
  const m = { subject: "Rules", text: "Keep 25% cash. Max position 90%.\n\nOn Wed, 16 Dec 2026 at 18:40, Pilot wrote:\n> pause everything" } as InMail;
  assert.ok(!newText(m.text).includes("pause"));
  const c = (field: string, v: object, quote: string) => ({ field, number_value: null, list_value: null, boolean_value: null, quote, ...v });
  const x = {
    changes: [
      c("min_cash_pct", { number_value: 25 }, "Keep 25% cash"),
      c("max_position_pct", { number_value: 90 }, "Max position 90%"),
      c("paused", { boolean_value: true }, "pause everything"),
    ],
    instructions: [], cancel_instructions: [],
  } as unknown as Extracted;
  const o = applyChanges(DEFAULT_RULES, x, m);
  assert.equal(o.next.min_cash_pct, 25);
  assert.equal(o.next.max_position_pct, 10);
  assert.equal(o.next.paused, false);
  assert.equal(o.applied.length, 1);
  assert.equal(o.rejected.length, 2);
});

test("SEC feed is understood", () => {
  const xml = `<feed><entry><title>8-K - ACME &amp; CO (0000320193) (Filer)</title><link rel="alternate" type="text/html" href="https://www.sec.gov/Archives/edgar/data/320193/1/1-index.htm"/><summary type="html"> &lt;b&gt;Filed:&lt;/b&gt; 2026-12-17 &lt;br&gt;Item 1.01: Entry into a Material Definitive Agreement</summary><updated>2026-12-17T08:01:02-05:00</updated></entry><entry><title>10-K - X (0000000001) (Filer)</title></entry></feed>`;
  const [e, ...rest] = parseFeed(xml);
  assert.equal(rest.length, 0);
  assert.equal(e.company, "ACME & CO");
  assert.equal(e.cik, 320193);
  assert.match(e.summary, /Item 1\.01/);
});

test("the whole pilot, Wed 16 to Sun 20 December", async () => {
  const { w, mail, database, run } = await setup();
  stocks(w, "A B C D E F G H I J K L M N O P Q R S T U V W X Y Z");
  stocks(w, "HALT"); w.prices.PENNY = 3;
  w.buyAll();
  const newsFor = (names: string, n: number) => { w.news = names.split(" ").map((s) => w.article(s, n)); };
  const limits = (label: string) => {
    for (const [s, h] of Object.entries(w.held)) assert.ok(h.qty * h.avg <= w.equity * 0.1, `${label}: ${s} is above 10%`);
    assert.ok(w.cash >= w.equity * 0.1 - 1, `${label}: cash reserve broken`);
  };

  // Wed midnight: buys straight away
  w.go("2026-12-16T19:30:00Z"); newsFor("A B C D E F G PENNY HALT", 1);
  assert.deepEqual((await run("midnight", "2026-12-16T19:30:00Z")).errors, []);
  assert.equal(Object.keys(w.held).length, 6); limits("wed");
  assert.ok(!w.held.PENNY && !w.held.HALT);
  assert.equal(mail.sent.length, 0, "no report at midnight");

  // Thu evening: sells queued, buys queued, report sent
  ["A", "B", "C", "D"].forEach((s) => { w.prices[s] = 104; }); w.prices.E = 97;
  w.go("2026-12-17T13:20:00Z"); newsFor("H I J K L M N", 2);
  const thu = await run("evening", "2026-12-17T13:20:00Z");
  assert.deepEqual(thu.errors, []);
  assert.equal(w.orders.filter((o) => o.status === "new" && o.side === "sell").length, 6);
  const queuedBuys = w.orders.filter((o) => o.status === "new" && o.side === "buy");
  assert.ok(queuedBuys.length >= 4 && queuedBuys.length <= 6);
  assert.equal(mail.sent.length, 1);
  assert.equal(mail.sent[0].subject, "Anchorline pilot – daily report – Thu 17 Dec 2026");
  assert.match(mail.sent[0].text, /waiting for the US market to open/);

  // Running the same slot again must not double anything or sell what was just ordered
  const before = w.orders.length; w.go("2026-12-17T13:40:00Z");
  w.news = w.news.slice(0, queuedBuys.length);
  await run("evening", "2026-12-17T13:40:00Z");
  assert.equal(w.orders.length, before, "re-run placed extra orders");

  // Thu midnight: queued orders have filled
  w.go("2026-12-17T14:31:00Z"); limits("thu open");
  w.go("2026-12-17T19:10:00Z"); newsFor("O P Q R S T", 3);
  assert.deepEqual((await run("midnight", "2026-12-17T19:10:00Z")).errors, []);
  limits("thu midnight");
  const closed = (await database.all("trades")).filter((t) => t.status === "closed");
  assert.equal(closed.length, 6 + queuedBuys.length);
  assert.equal(closed.find((t) => t.symbol === "A")!.pnl > 0, true);
  assert.equal(closed.find((t) => t.symbol === "E")!.pnl < 0, true);
  const bz = (await database.all("sources")).find((s) => s.name === "Benzinga")!;
  assert.equal(bz.wins, 4); assert.equal(bz.losses, 1);
  assert.equal(Number(bz.trust_score), 0.6);

  // Fri evening buys, Fri midnight sells everything and buys nothing
  w.go("2026-12-18T13:05:00Z"); newsFor("U V W X Y Z", 4);
  assert.deepEqual((await run("evening", "2026-12-18T13:05:00Z")).errors, []);
  w.held.ZZZ = { qty: 3, avg: 10 }; w.prices.ZZZ = 10; // something we never opened
  w.go("2026-12-18T19:20:00Z"); newsFor("A B C", 5);
  assert.deepEqual((await run("midnight", "2026-12-18T19:20:00Z")).errors, []);
  assert.deepEqual(w.held, {});
  const all = await database.all("trades");
  assert.ok(all.every((t) => t.status === "closed" && t.news_url.startsWith("https://") && t.reason));
  assert.ok(all.length >= 20, `${all.length} trades`);

  // Weekend: no trading, still reports
  const orders = w.orders.length;
  for (const d of ["19", "20"]) {
    assert.equal((await run("evening", `2026-12-${d}T13:30:00Z`)).status, "ok");
    assert.equal((await run("midnight", `2026-12-${d}T19:30:00Z`)).status, "ok");
  }
  assert.equal(w.orders.length, orders);
  assert.match(mail.sent.at(-1)!.text, /Nothing was traded since the last report: US markets are closed on Sundays/);
  assert.match(mail.sent.at(-2)!.text, /End of the pilot window/);

  // A later weekday: window is over
  w.go("2026-12-21T13:30:00Z"); newsFor("A B", 6);
  await run("evening", "2026-12-21T13:30:00Z");
  assert.equal(w.orders.length, orders);
});

test("emails: Karthik's change is applied and confirmed; others are ignored", async () => {
  const { w, mail, database, run } = await setup();
  stocks(w, "A B TSLA");
  w.news = ["A", "B", "TSLA"].map((s) => w.article(s));
  const trades = (() => { w.buyAll(); return w.gemini; })();
  w.gemini = (kind, input) => kind === "trades" ? trades(kind, input) : {
    changes: [
      { field: "block_symbols", number_value: null, list_value: ["TSLA"], boolean_value: null, quote: "Do not buy Tesla" },
      { field: "max_new_positions_per_run", number_value: 1, list_value: null, boolean_value: null, quote: "one new stock at a time" },
    ], instructions: [], cancel_instructions: [],
  };
  mail.add("Do not buy Tesla. Only one new stock at a time please.");
  mail.add("Pause everything!", { from: ["anand@anchorline.com"] });
  mail.add("Pause everything!", { authResults: "mx.google.com; spf=softfail smtp.mailfrom=squad_1@pg27.mesaschool.co" });
  const r = await run("evening", "2026-12-17T13:20:00Z");
  assert.deepEqual(r.errors, []);
  assert.equal(w.geminiCalls.filter((c) => c.startsWith("EMAIL")).length, 1, "only the genuine email reaches the AI");
  assert.deepEqual(mail.read, [1, 2, 3]);
  const rules = (await database.all("rules")).at(-1)!;
  assert.deepEqual(rules.blocked_symbols, ["TSLA"]);
  assert.equal(rules.paused, false);
  assert.match(rules.quoted_change, /Do not buy Tesla/);
  assert.deepEqual(w.orders.map((o) => o.symbol).filter((s) => s === "TSLA"), []);
  assert.equal(w.orders.length, 1);
  const emails = await database.all("emails");
  assert.deepEqual(emails.map((e) => e.status), ["applied", "ignored – not from Karthik", "ignored – not from Karthik"]);
  assert.equal(emails[0].reply_sent, true);
  assert.match(mail.sent[0].subject, /^Re: Rules/);
  assert.match(mail.sent[0].text, /Blocked stocks: TSLA/);
  assert.match(mail.sent[1].text, /Applied: Blocked stocks/);
});

test("pause: no buying, but existing positions are still sold", async () => {
  const { w, mail, run } = await setup();
  stocks(w, "A B"); w.buyAll(); w.go("2026-12-17T13:20:00Z"); w.news = [w.article("A")];
  await run("evening", "2026-12-17T13:20:00Z");
  const buy = w.gemini;
  w.gemini = (k, i) => k === "trades" ? buy(k, i) : { changes: [{ field: "paused", number_value: null, list_value: null, boolean_value: true, quote: "pause" }], instructions: [], cancel_instructions: [] };
  mail.add("Please pause");
  w.go("2026-12-17T19:20:00Z"); w.news = [w.article("B", 2)];
  const r = await run("midnight", "2026-12-17T19:20:00Z");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(w.held, {});
  assert.ok(!w.orders.some((o) => o.symbol === "B"));
});

test("one broken service does not stop the rest", async () => {
  const { w, mail, database, run } = await setup();
  stocks(w, "A"); w.buyAll(); w.go("2026-12-17T19:20:00Z"); w.news = [w.article("A")];
  mail.broken = true;
  const r = await run("midnight", "2026-12-17T19:20:00Z");
  assert.equal(r.status, "partial");
  assert.ok(w.held.A, "still traded without email");
  assert.equal((await database.all("snapshots")).length, 1);

  mail.broken = false;
  w.down.add("generativelanguage"); w.prices.B = 100; w.go("2026-12-18T13:20:00Z"); w.news = [w.article("B", 9)];
  const r2 = await run("evening", "2026-12-18T13:20:00Z");
  assert.equal(r2.status, "partial");
  assert.equal(w.orders.filter((o) => o.side === "sell").length, 1, "still sold without the AI");
  assert.equal(mail.sent.length, 1);
  assert.match(mail.sent[0].text, /NEEDS ATTENTION/);

  w.down.add("paper-api");
  const r3 = await run("evening", "2026-12-21T13:20:00Z");
  assert.equal(r3.status, "partial");
  assert.equal(mail.sent.length, 2, "report still sent without the broker");

  w.down.add("db.test");
  const r4 = await run("evening", "2026-12-21T13:50:00Z");
  assert.equal(r4.status, "failed");
  assert.match(mail.sent[2].subject, /could not run/);
});

test("AI answers that do not match a real story are thrown away", async () => {
  const { w, run } = await setup();
  stocks(w, "A B EVIL"); w.go("2026-12-17T19:20:00Z"); w.news = [w.article("A"), w.article("B")];
  const reason = "A very specific and confirmed event took place.";
  w.gemini = () => ({ decisions: [
    { id: "c1", symbol: "EVIL", decision: "buy", confidence: 1, reason, news_url: "https://x.com" },
    { id: "c9", symbol: "B", decision: "buy", confidence: 1, reason, news_url: "https://x.com" },
    { id: "c2", symbol: "B", decision: "buy", confidence: 7, reason, news_url: "https://x.com" },
    { id: "c2", symbol: "B", decision: "skip", confidence: 1, reason, news_url: "https://x.com" },
  ] });
  await run("midnight", "2026-12-17T19:20:00Z");
  assert.equal(w.orders.length, 0);
});

test("two copies of a run at once: only one works", async () => {
  const { w, run } = await setup();
  stocks(w, "A"); w.buyAll(); w.go("2026-12-17T19:20:00Z"); w.news = [w.article("A")];
  const rs = await Promise.all([run("midnight", "2026-12-17T19:20:00Z"), run("midnight", "2026-12-17T19:20:00Z")]);
  assert.deepEqual(rs.map((r) => r.status).sort(), ["ok", "skipped"]);
  assert.equal(w.orders.length, 1);
});

test("scheduled addresses refuse callers without the secret", async () => {
  const call = (h?: string) => handleCron(new Request("http://x/", { headers: h ? { authorization: h } : {} }), "evening");
  assert.equal((await call()).status, 401);
  assert.equal((await call("Bearer wrong")).status, 401);
  const keep = env("CRON_SECRET");
  delete process.env.CRON_SECRET;
  assert.equal((await call("Bearer undefined")).status, 500);
  process.env.CRON_SECRET = keep;
});

const ask = (text: string, o: object = {}) => ({ text, quote: text, applies_to: "buy", once: false, sell_everything: false, conflict: "none", support: "full", ...o });
const asked = (...instructions: object[]) => ({ changes: [], instructions, cancel_instructions: [] });

test("standing instructions: saved, passed to the AI, and a broken one always means no purchase", async () => {
  const { w, mail, database, run } = await setup();
  stocks(w, "A NVDA B"); w.buyAll();
  const yes = w.gemini;
  w.gemini = (kind, input) => {
    if (kind === "email") return asked(
      ask("Avoid tech stocks"), ask("Spend at most $2,000 per stock"),
      ask("Use real money", { conflict: "needs_real_money" }), ask("Short Tesla", { conflict: "needs_borrowing" }),
      ask("Trade bitcoin too", { support: "not_possible" }));
    const d = yes(kind, input) as { decisions: Record<string, unknown>[] };
    // The pretend AI says "buy" but also marks the broken instruction: code must still refuse.
    return { decisions: d.decisions.map((x) => ({ ...x, broken_instruction_id: x.symbol === "NVDA" ? "v2-1" : null, max_dollars: 2000 })) };
  };
  mail.add("Avoid tech stocks. Spend at most $2,000 per stock. Use real money. Short Tesla. Trade bitcoin too.");
  w.news = ["A", "NVDA", "B"].map((s) => w.article(s));
  const r = await run("evening", "2026-12-17T13:20:00Z");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(w.orders.map((o) => `${o.symbol} ${o.qty}`).sort(), ["A 19", "B 19"], "NVDA skipped, $2,000 respected");
  assert.ok(w.geminiOrders.at(-1)!.includes("[v2-1] (given 2026-12-17) Avoid tech stocks"));
  const rules = (await database.all("rules")).at(-1)!;
  assert.equal(rules.version, 2);
  assert.equal(rules.instructions.length, 3);
  const reply = mail.sent[0].text;
  assert.match(reply, /now in force[\s\S]*Avoid tech stocks/);
  assert.match(reply, /"Use real money": refused, because the pilot may only ever use pretend money/);
  assert.match(reply, /"Short Tesla": refused, because the pilot may never borrow/);
  assert.match(reply, /Trade bitcoin too \(Saved .* no way to do this itself/);
  assert.match(mail.sent[1].text, /NVDA was skipped because of "Avoid tech stocks"/);
  assert.equal((await database.all("runs"))[0].instruction_skips[0].symbol, "NVDA");

  // The next email withdraws one; the other stays.
  w.gemini = (kind, input) => kind === "email"
    ? { changes: [], instructions: [], cancel_instructions: [{ id: "v2-1", quote: "Tech is fine again" }] } : yes(kind, input);
  mail.add("Tech is fine again");
  await run("midnight", "2026-12-17T19:20:00Z");
  const after = (await database.all("rules")).at(-1)!;
  assert.equal(after.version, 3);
  assert.ok(!after.instructions.some((i: { text: string }) => i.text === "Avoid tech stocks"));
  assert.equal(after.instructions.length, 2);
});

test("'sell everything' closes all positions once, buys nothing in that run, then trading resumes", async () => {
  const { w, mail, database, run } = await setup();
  stocks(w, "A B C D"); w.buyAll(); w.go("2026-12-17T13:20:00Z"); w.news = [w.article("A"), w.article("B")];
  await run("evening", "2026-12-17T13:20:00Z");
  const yes = w.gemini;
  w.gemini = (kind, input) => kind === "email" ? asked(ask("Sell everything", { applies_to: "sell", sell_everything: true, once: true })) : yes(kind, input);
  mail.add("Sell everything");
  w.go("2026-12-17T19:20:00Z"); w.news = [w.article("C", 2)];
  assert.deepEqual((await run("midnight", "2026-12-17T19:20:00Z")).errors, []);
  assert.deepEqual(w.held, {});
  assert.ok(!w.orders.some((o) => o.symbol === "C"));
  const sold = (await database.all("trades")).find((t) => t.symbol === "A")!;
  assert.match(sold.exit_reason, /Karthik's instruction: Sell everything/);
  const rules = (await database.all("rules")).at(-1)!;
  assert.equal(rules.origin, "system");
  assert.deepEqual(rules.instructions, []);
  await run("midnight", "2026-12-17T19:40:00Z");
  assert.deepEqual(w.held, {}, "repeating the run does not buy either");
  w.go("2026-12-18T13:20:00Z"); w.news = [w.article("D", 3)];
  await run("evening", "2026-12-18T13:20:00Z");
  assert.ok(w.orders.some((o) => o.symbol === "D"), "buying resumes at the next run");
});

test("'sell everything' on a weekend waits for the next trading run", async () => {
  const { w, mail, database, run } = await setup();
  w.gemini = () => asked(ask("Sell everything", { applies_to: "sell", sell_everything: true, once: true }));
  mail.add("Sell everything");
  await run("evening", "2026-12-19T13:20:00Z");
  assert.equal((await database.all("rules")).at(-1)!.instructions.length, 1);
});

test("selling instructions: keep one stock, sell the rest, but never past the final day", async () => {
  const { w, mail, run } = await setup();
  stocks(w, "A B"); w.buyAll(); w.go("2026-12-17T13:20:00Z"); w.news = [w.article("A"), w.article("B")];
  await run("evening", "2026-12-17T13:20:00Z");
  w.gemini = (kind) => kind === "email" ? asked(ask("Keep A until Friday", { applies_to: "sell" }))
    : kind === "holdings" ? { positions: [{ symbol: "A", action: "hold", instruction_id: "v2-1", why: "Karthik wants to keep A." }, { symbol: "B", action: "hold", instruction_id: "made-up", why: "x" }] }
    : { decisions: [] };
  mail.add("Keep A until Friday");
  w.news = [];
  assert.deepEqual((await run("midnight", "2026-12-17T19:20:00Z")).errors, []);
  assert.deepEqual(Object.keys(w.held), ["A"]);
  await run("midnight", "2026-12-18T19:20:00Z");
  assert.deepEqual(w.held, {});
});

test("if Karthik's email cannot be processed, nothing is bought and the email is tried again", async () => {
  const { w, mail, database, run } = await setup();
  stocks(w, "A B"); w.buyAll(); const yes = w.gemini;
  w.gemini = (kind, input) => { if (kind === "email") throw new Error("AI down"); return yes(kind, input); };
  mail.add("Avoid tech stocks");
  w.go("2026-12-17T19:20:00Z"); w.news = [w.article("A")];
  const r = await run("midnight", "2026-12-17T19:20:00Z");
  assert.equal(r.status, "partial");
  assert.equal(w.orders.length, 0);
  assert.deepEqual(mail.read, []);
  w.gemini = (kind, input) => kind === "email" ? asked(ask("Avoid tech stocks", { quote: "words he never wrote" })) : yes(kind, input);
  w.go("2026-12-18T13:20:00Z"); w.news = [w.article("A", 2)];
  assert.deepEqual((await run("evening", "2026-12-18T13:20:00Z")).errors, []);
  assert.equal((await database.all("rules")).at(-1)!.instructions[0].text, "Avoid tech stocks", "falls back to his own words");
  assert.equal(w.orders.length, 1);
});

test("dashboard: live figures and the run schedule, including a missed run", async () => {
  const { w } = await setup();
  w.go("2026-12-17T15:00:00Z");
  const live = await readLive();
  assert.equal(live.equity, 100_000);
  assert.equal(live.previousClose, 99_000);
  assert.equal(live.market.isOpen, true);

  const ran = (kind: "evening" | "midnight", started_at: string) => ({ kind, started_at });
  const at = (iso: string, runs: ReturnType<typeof ran>[]) => Object.fromEntries(schedule(new Date(iso), runs).map((d) => [d.kind, d]));
  const history = [ran("midnight", "2026-12-16T19:30:00Z")];
  assert.equal(at("2026-12-17T12:00:00Z", history).evening.state, "scheduled", "not live yet yesterday evening");
  assert.equal(at("2026-12-17T13:20:00Z", history).evening.state, "due now");
  assert.equal(at("2026-12-17T14:30:00Z", history).evening.state, "missed");
  const fine = at("2026-12-17T14:30:00Z", [...history, ran("evening", "2026-12-17T13:40:00Z")]);
  assert.equal(fine.evening.state, "scheduled");
  assert.equal(fine.evening.from, "2026-12-18T13:00:00.000Z");
  assert.equal(fine.midnight.from, "2026-12-17T19:00:00.000Z");
});

test("an email from Karthik that fails twice stops blocking: trading goes on, it is reported, and he is asked to resend", async () => {
  const { w, mail, database, run } = await setup();
  stocks(w, "A B"); w.buyAll(); const yes = w.gemini;
  w.gemini = (kind, input) => { if (kind === "email") throw new Error("unreadable"); return yes(kind, input); };
  mail.add("Something odd", { subject: "New rules" });

  w.go("2026-12-17T19:20:00Z"); w.news = [w.article("A")];
  await run("midnight", "2026-12-17T19:20:00Z");
  assert.equal(w.orders.length, 0, "first failure blocks buying");
  assert.equal(mail.sent.length, 0);

  w.go("2026-12-18T13:20:00Z"); w.news = [w.article("B", 2)];
  await run("evening", "2026-12-18T13:20:00Z");
  assert.deepEqual(w.orders.map((o) => o.symbol), ["B"], "second failure no longer blocks");
  assert.deepEqual(mail.read, [1]);
  assert.equal(mail.sent.length, 2);
  assert.equal(mail.sent[0].to, "squad_1@pg27.mesaschool.co");
  assert.match(mail.sent[0].text, /could not apply your email "New rules"[\s\S]*send your request again/);
  assert.match(mail.sent[1].text, /Karthik's email "New rules": could not be applied/);
  const [row] = await database.all("emails");
  assert.equal(row.attempts, 2);
  assert.equal(row.reply_sent, true);
  assert.equal((await database.all("rules")).length, 1, "rules unchanged");

  const calls = w.geminiCalls.filter((c) => c.startsWith("EMAIL")).length;
  await run("midnight", "2026-12-18T19:20:00Z");
  assert.equal(w.geminiCalls.filter((c) => c.startsWith("EMAIL")).length, calls, "not tried a third time");
});

test("an email whose change was saved before a failure is confirmed, not reported as failed", async () => {
  const { w, mail, database, run } = await setup();
  w.gemini = () => asked(ask("Avoid tech stocks"));
  mail.add("Avoid tech stocks");
  await run("evening", "2026-12-17T13:20:00Z");
  await database.pg.exec("update emails set status = 'error', attempts = 1");
  mail.read = []; mail.sent = [];
  assert.deepEqual((await run("midnight", "2026-12-17T19:20:00Z")).errors, []);
  assert.equal((await database.all("emails"))[0].status, "applied");
  assert.equal((await database.all("rules")).length, 2, "not applied twice");
  assert.match(mail.sent[0].text, /Done\. These rule changes are in force/);
});

test("story picking: clear company events come before chatter", () => {
  const now = new Date("2026-12-17T19:00:00Z");
  const s = (headline: string, summary = "") => scoreStory({ symbol: "A", headline, summary, source: "Benzinga", url: "https://x.com", published_at: "2026-12-17T13:00:00Z" }, now);
  const events: [string, string][] = [
    ["Acme Q3 Adj. EPS $1.20 Beats $1.05 Estimate, Sales $1.200B Beat $1.100B Estimate", "earnings beat"],
    ["Acme Raises FY2026 Adj EPS Guidance from $4.10-$4.20 to $4.40-$4.50 vs $4.25 Est", "raised guidance"],
    ["Acme Says FDA Approved Its Treatment For Severe Asthma", "regulatory approval"],
    ["Acme To Be Acquired By Bolt For $45 Per Share In Cash", "merger or acquisition"],
    ["Acme Awarded $310M Contract By US Navy", "contract win"],
    ["Morgan Stanley Upgrades Acme to Overweight, Raises Price Target to $120", "analyst upgrade"],
    ["Acme Announces Phase 3 Trial Met Primary Endpoint", "successful trial"],
    ["Acme Q3 EPS $0.80 Misses $1.05 Estimate", "earnings miss"],
    ["Acme Cuts FY2026 Sales Guidance", "cut guidance"],
  ];
  for (const [h, e] of events) assert.equal(s(h).event, e, h);
  const chatter = [
    "12 Health Care Stocks Moving In Thursday's Pre-Market Session",
    "Acme Unusual Options Activity For December 17",
    "How To Earn $500 A Month From Acme Stock Ahead Of Q3 Earnings",
    "If You Invested $1000 In This Stock 10 Years Ago",
    "What Analysts Are Saying About Acme Stock", "Peering Into Acme's Recent Short Interest",
  ];
  const weakestGood = Math.min(...events.slice(0, 7).map(([h]) => s(h).score));
  for (const h of chatter) assert.ok(s(h).score < 0, h);
  assert.ok(s("Acme Q3 EPS $0.80 Misses $1.05 Estimate").score < weakestGood, "bad news ranks below good news");
  assert.equal(s("Acme Shares Are Trading Higher: What's Going On?", "The company reported better-than-expected quarterly earnings.").event, "earnings beat");
  assert.ok(isFund("SPDR S&P 500 ETF Trust") && isFund("ProShares UltraPro QQQ") && isFund("Acme Acquisition Corp. Class A"));
  assert.ok(!isFund("Apple Inc. Common Stock") && !isFund("Northern Trust Corporation") && !isFund("Realty Income Corporation") && !isFund("Energy Transfer LP Common Units"));
});

test("a run buys the best ideas from 0.6 confidence up and records the top 5 rejections", async () => {
  const { w, database, run } = await setup();
  const names = "A B C D E F G H I J K L TINY FUND".split(" ");
  stocks(w, names.join(" ")); w.illiquid.add("TINY"); w.names.FUND = "Big Index ETF";
  w.go("2026-12-17T19:20:00Z"); w.news = names.map((s) => w.article(s));
  const confidence: Record<string, number> = { A: 0.9, B: 0.8, C: 0.7, D: 0.6, E: 0.59, F: 0.55, G: 0.5, H: 0.4, I: 0.3, J: 0.2, K: 0.1, L: 0.05 };
  let asked: string[] = [];
  w.gemini = (_k, input) => {
    const items = JSON.parse(input.slice(input.indexOf("[{"))) as { id: string; symbol: string; news_url: string }[];
    asked = items.map((i) => i.symbol);
    return { decisions: items.map((i) => ({
      id: i.id, symbol: i.symbol, news_url: i.news_url, rank: 1, broken_instruction_id: null, max_dollars: null,
      decision: confidence[i.symbol] >= 0.55 ? "buy" : "skip", confidence: confidence[i.symbol], reason: `${i.symbol} reason that is long enough.` })) };
  };
  const r = await run("midnight", "2026-12-17T19:20:00Z");
  assert.deepEqual(r.errors, []);
  assert.ok(!asked.includes("TINY") && !asked.includes("FUND"));
  assert.deepEqual(w.orders.map((o) => o.symbol), ["A", "B", "C", "D"], "0.6 is bought, 0.59 is not");
  const notes = (await database.all("runs"))[0].notes as string[];
  const rejected = notes.filter((n) => n.startsWith("Rejected "));
  assert.deepEqual(rejected.map((n) => n.split(" ")[1]), ["E", "F", "G", "H", "I"]);
  assert.match(rejected[0], /confidence 0\.59\): E reason that is long enough\. Story: "E wins contract 1"/);
});
