// "npm run practice": reads real news and asks the AI, then prints what it WOULD buy.
// Places no orders, sends no emails, writes nothing to the database.
import * as alpaca from "../lib/alpaca";
import { PRICE_CUSHION_OPEN, safeError, TRUST } from "../lib/config";
import { currentRules, trustScores } from "../lib/db";
import { brokenInstructions, decide, rank, topRejected } from "../lib/decide";
import { money, newYorkDay } from "../lib/format";
import { gatherCandidates } from "../lib/news";
import { checkBuy } from "../lib/rules";

async function main() {
  const now = new Date();
  const rules = await currentRules();
  const scores = await trustScores();
  const trust = (s: string) => scores.get(s)?.trust_score ?? TRUST.start;
  const account = await alpaca.getAccount();
  console.log("\nPRACTICE ONLY: nothing will be bought.");
  console.log(`Account: ${money(account.equity)}, cash ${money(account.cash)}\nReading the last 24 hours of news...`);

  const { candidates, found, warnings } = await gatherCandidates({
    now, today: newYorkDay(now), rules,
    excludeSymbols: new Set((await alpaca.getPositions()).map((p) => p.symbol)), usedUrls: new Set(),
  });
  warnings.forEach((w) => console.log("Note:", w));
  console.log(`News on ${found} stocks; asking the AI about ${candidates.length}. This can take a minute...\n`);
  if (!candidates.length) return console.log("No usable news right now. That is fine.");

  let cashLeft = account.cash;
  let bought = 0;
  const instructions = rules.instructions.filter((i) => i.applies_to !== "sell");
  const decisions = await decide(candidates, now, null, Date.now() + 150_000, instructions);
  const broken = brokenInstructions(decisions, candidates, instructions);
  for (const s of broken.values()) console.log(`- ${s.symbol}: skipped because of "${s.instruction}"\n  ${s.reason}`);
  const picks = rank(decisions, candidates, trust, broken);
  for (const p of picks) {
    const c = p.candidate;
    const r = checkBuy({
      symbol: c.symbol, source: c.source, newsUrl: c.url, reason: p.reason, price: c.price, cushion: PRICE_CUSHION_OPEN,
      equity: account.equity, cashLeft, existingValue: 0, openedThisRun: bought, maxDollars: p.maxDollars,
    }, rules);
    if (r.qty < 1) {
      console.log(`- ${c.symbol}: the AI liked it, but the rules said no (${r.why})`);
      continue;
    }
    bought++;
    cashLeft -= r.qty * c.price * PRICE_CUSHION_OPEN;
    console.log(`- WOULD BUY ${r.qty} ${c.symbol} at about ${money(c.price)} (confidence ${p.confidence})\n  ${p.reason}\n  ${c.url}`);
  }
  for (const r of topRejected(decisions, candidates, picks)) console.log(`- ${r}`);
  if (!bought) console.log("No news met the bar this time. A quiet run is fine.");
  console.log("\nPractice finished. Nothing was bought.\n");
}

main().catch((e) => {
  console.error("Practice run failed:", safeError(e));
  process.exit(1);
});
