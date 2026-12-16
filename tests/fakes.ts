// Stand-ins for Supabase, Alpaca, Gemini and the SEC, so whole runs can be tested with no real accounts.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { newYorkDay } from "../lib/format";
import type { InMail, Mailer } from "../lib/types";

export function setEnv() {
  Object.assign(process.env, {
    ALPACA_API_KEY_ID: "fake-key", ALPACA_API_SECRET_KEY: "fake-secret", GEMINI_API_KEY: "fake-gemini",
    SUPABASE_URL: "http://db.test", SUPABASE_SECRET_KEY: "fake-supabase",
    GMAIL_ADDRESS: "pilot@gmail.com", GMAIL_APP_PASSWORD: "fake-password",
    REPORT_TO: "squad_1@pg27.mesaschool.co", CONTROL_SENDER: "squad_1@pg27.mesaschool.co",
    CRON_SECRET: "cron-secret-for-tests",
  });
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const OPS: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

/** Real Postgres (in memory) running the real schema.sql, behind a tiny version of Supabase's web API. */
export async function makeDb() {
  const pg = new PGlite();
  await pg.exec("create role service_role;");
  const schema = readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8");
  await pg.exec(schema);
  await pg.exec(schema); // must be safe to run twice

  async function handle(method: string, url: URL, headers: Headers, body: string) {
    const table = url.pathname.split("/").pop()!;
    const args: unknown[] = [];
    const where: string[] = [];
    let order = "";
    let limit = "";
    for (const [k, v] of url.searchParams) {
      if (["select", "columns", "on_conflict"].includes(k)) continue;
      if (k === "order") {
        const [c, d] = v.split(".");
        order = ` order by "${c}" ${d === "desc" ? "desc" : "asc"}`;
      } else if (k === "limit") {
        limit = ` limit ${Number(v)}`;
      } else if (v === "not.is.null") {
        where.push(`"${k}" is not null`);
      } else {
        const dot = v.indexOf(".");
        const op = v.slice(0, dot);
        const val = v.slice(dot + 1);
        if (op === "in") {
          args.push((val.slice(1, -1).match(/"(?:[^"\\]|\\.)*"|[^,]+/g) ?? []).map((x) => x.replace(/^"|"$/g, "")));
          where.push(`"${k}"::text = any($${args.length}::text[])`);
        } else {
          if (!OPS[op]) throw new Error(`fake db: unsupported filter ${k}=${v}`);
          args.push(val);
          where.push(`"${k}" ${OPS[op]} $${args.length}`);
        }
      }
    }
    const w = where.length ? ` where ${where.join(" and ")}` : "";
    let q = `select * from ${table}${w}${order}${limit}`;
    if (method !== "GET") {
      const rows = [JSON.parse(body)].flat() as Row[];
      const names = Object.keys(rows[0]).map((c) => `"${c}"`);
      const cols = names.join(",");
      args.push(JSON.stringify(rows));
      const src = `(select ${cols} from json_populate_recordset(null::${table}, $${args.length}::json))`;
      if (method === "PATCH") {
        q = `update ${table} set (${cols}) = ${src}${w} returning *`;
        if (names.length === 1) q = `update ${table} set ${cols} = ${src}${w} returning *`;
      } else {
        const key = url.searchParams.get("on_conflict") ?? (table === "sources" ? "name" : "id");
        const merge = headers.get("prefer")?.includes("merge-duplicates");
        q = `insert into ${table} (${cols}) ${src}`;
        if (merge) q += ` on conflict (${key}) do update set ${names.map((n) => `${n} = excluded.${n}`).join(",")}`;
        q += " returning *";
      }
    }
    try {
      const r = await pg.query<{ j: string }>(`with x as (${q}) select coalesce(json_agg(row_to_json(x)), '[]')::text as j from x`, args);
      const rows = JSON.parse(r.rows[0].j) as Row[];
      return { status: 200, json: headers.get("accept")?.includes("pgrst.object") ? rows[0] : rows };
    } catch (e) {
      const x = e as { code?: string; message: string };
      return { status: x.code === "23505" ? 409 : 400, json: { code: x.code, message: x.message, details: null, hint: null } };
    }
  }

  return {
    pg,
    handle,
    all: async (table: string) => (await pg.query<Row>(`select * from ${table} order by 1`)).rows,
    listen: (port: number) =>
      createServer(async (req, res) => {
        let body = "";
        for await (const c of req) body += c;
        const r = await handle(req.method!, new URL(req.url!, "http://x"), new Headers(req.headers as Record<string, string>), body);
        res.writeHead(r.status, { "content-type": "application/json" }).end(JSON.stringify(r.json));
      }).listen(port),
  };
}

interface FakeOrder {
  id: string; client_order_id: string; symbol: string; side: string; status: string; qty: string;
  filled_qty: string; filled_avg_price: string | null; filled_at: string | null;
}

const json = (x: unknown, status = 200) =>
  new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json" } });

/** A pretend market and broker. It refuses to let the system short a stock or borrow money. */
export class World {
  now = new Date("2026-12-17T13:20:00Z");
  cash = 100_000;
  prices: Record<string, number> = {};
  held: Record<string, { qty: number; avg: number }> = {};
  orders: FakeOrder[] = [];
  illiquid = new Set<string>();
  names: Record<string, string> = {};
  news: object[] = [];
  geminiCalls: string[] = [];
  geminiOrders: string[] = [];
  gemini: (kind: "email" | "trades" | "holdings", input: string) => unknown = () => ({ decisions: [] });
  down = new Set<string>(["sec.gov"]);
  days = ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21"];
  constructor(public database: Awaited<ReturnType<typeof makeDb>>) {}

  get isOpen() {
    const m = this.now.getUTCHours() * 60 + this.now.getUTCMinutes();
    return this.days.includes(newYorkDay(this.now)) && m >= 870 && m < 1260;
  }
  get nextOpen() {
    return this.days.map((d) => `${d}T14:30:00Z`).find((o) => new Date(o) > this.now) ?? "2026-12-22T14:30:00Z";
  }
  get equity() {
    return this.cash + Object.entries(this.held).reduce((a, [s, h]) => a + h.qty * this.prices[s], 0);
  }

  fill(o: FakeOrder) {
    const q = Number(o.qty);
    const p = this.prices[o.symbol];
    const h = this.held[o.symbol];
    if (o.side === "buy") {
      this.cash -= q * p;
      this.held[o.symbol] = { qty: (h?.qty ?? 0) + q, avg: p };
    } else {
      if (!h || h.qty < q) throw new Error(`TEST: short sale of ${o.symbol}`);
      this.cash += q * p;
      h.qty -= q;
      if (!h.qty) delete this.held[o.symbol];
    }
    if (this.cash < 0) throw new Error("TEST: borrowed money");
    Object.assign(o, { status: "filled", filled_qty: o.qty, filled_avg_price: String(p), filled_at: this.now.toISOString() });
  }
  /** Move time forward. Queued orders fill once the market is open. */
  go(iso: string) {
    this.now = new Date(iso);
    if (this.isOpen) this.orders.filter((o) => o.status === "new").forEach((o) => this.fill(o));
  }

  article(symbol: string, n = 1, extra: object = {}) {
    return {
      id: n, headline: `${symbol} wins contract ${n}`, summary: `${symbol} signed a large confirmed contract.`,
      source: "benzinga", url: `https://www.benzinga.com/news/${symbol}-${n}`, symbols: [symbol],
      created_at: new Date(this.now.getTime() - 3600_000).toISOString(), updated_at: "", ...extra,
    };
  }
  /** Makes the pretend AI say "buy" to everything. */
  buyAll() {
    this.gemini = (_kind, input) => ({
      decisions: JSON.parse(input.slice(input.indexOf("[{"))).map((c: Row) => ({
        id: c.id, symbol: c.symbol, rank: 1, news_url: c.news_url, decision: "buy", confidence: 0.8,
        reason: `${c.symbol} signed a large confirmed contract, which should lift its sales this year.`,
      })),
    });
  }

  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input));
    const method = init.method ?? req?.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : req ? await req.text() : "";
    for (const d of this.down) if (url.href.includes(d)) return json({ message: "service down" }, 403);

    if (url.host === "db.test") {
      const r = await this.database.handle(method, url, new Headers(init.headers ?? req?.headers), body);
      return json(r.json, r.status);
    }
    if (url.host === "generativelanguage.googleapis.com") {
      const asked = JSON.parse(body);
      const text = asked.contents[0].parts[0].text as string;
      this.geminiOrders.push(JSON.stringify(asked.systemInstruction));
      this.geminiCalls.push(text);
      const answer = this.gemini(text.startsWith("EMAIL") ? "email" : text.startsWith("HOLDINGS") ? "holdings" : "trades", text);
      return json({
        candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(answer) }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 4000, candidatesTokenCount: 800, thoughtsTokenCount: 200 },
      });
    }
    if (url.host === "data.alpaca.markets") {
      if (url.pathname === "/v1beta1/news") return json({ news: this.news, next_page_token: null });
      const symbols = url.searchParams.get("symbols")!.split(",").filter((s) => this.prices[s]);
      return json(Object.fromEntries(symbols.map((s) => [s, {
        latestTrade: { p: this.prices[s], t: this.now.toISOString() },
        dailyBar: { c: this.prices[s], t: "2026-12-15T05:00:00Z", v: this.illiquid.has(s) ? 1000 : 1_000_000 },
      }])));
    }
    if (url.host !== "paper-api.alpaca.markets") throw new Error(`TEST: unexpected address ${url.href}`);

    const p = url.pathname;
    if (p === "/v2/account") {
      return json({ equity: String(this.equity), cash: String(this.cash), last_equity: "99000", buying_power: "400000", trading_blocked: false, account_blocked: false });
    }
    if (p === "/v2/clock") return json({ timestamp: this.now.toISOString(), is_open: this.isOpen, next_open: this.nextOpen, next_close: "" });
    if (p === "/v2/calendar") {
      const [from, to] = [url.searchParams.get("start")!, url.searchParams.get("end")!];
      return json(this.days.filter((d) => d >= from && d <= to).map((date) => ({ date })));
    }
    if (p === "/v2/positions") {
      return json(Object.entries(this.held).map(([symbol, h]) => {
        const queued = this.orders.filter((o) => o.symbol === symbol && o.side === "sell" && o.status === "new");
        const free = h.qty - queued.reduce((a, o) => a + Number(o.qty), 0);
        return {
          symbol, qty: String(h.qty), qty_available: String(free), avg_entry_price: String(h.avg),
          current_price: String(this.prices[symbol]), market_value: String(h.qty * this.prices[symbol]),
          unrealized_pl: String(h.qty * (this.prices[symbol] - h.avg)),
        };
      }));
    }
    if (p.startsWith("/v2/assets/")) {
      return json({ name: this.names[p.split("/").pop()!] ?? "Some Company Inc", class: "us_equity", exchange: "NASDAQ", status: "active", tradable: !p.endsWith("/HALT") });
    }
    if (p === "/v2/orders" && method === "GET") return json(this.orders.filter((o) => o.status === "new"));
    if (p === "/v2/orders" && method === "POST") {
      const b = JSON.parse(body);
      if (this.orders.some((o) => o.client_order_id === b.client_order_id)) return json({ message: "client_order_id must be unique" }, 422);
      if (b.type !== "market" || b.time_in_force !== "day") throw new Error("TEST: wrong order type");
      const o: FakeOrder = {
        id: `o${this.orders.length + 1}`, client_order_id: b.client_order_id, symbol: b.symbol, side: b.side,
        status: "new", qty: b.qty, filled_qty: "0", filled_avg_price: null, filled_at: null,
      };
      this.orders.push(o);
      if (this.isOpen) this.fill(o);
      return json(o);
    }
    const o = p.endsWith("by_client_order_id")
      ? this.orders.find((x) => x.client_order_id === url.searchParams.get("client_order_id"))
      : this.orders.find((x) => p.endsWith(`/${x.id}`));
    if (!o) return json({ message: "order not found" }, 404);
    if (method === "DELETE") {
      if (o.status === "new") o.status = "canceled";
      return new Response(null, { status: 204 });
    }
    return json(o);
  };
}

export const GOOD_AUTH =
  "mx.google.com; dkim=pass header.i=@pg27.mesaschool.co header.s=google header.b=abc; " +
  "spf=pass (google.com: domain of squad_1@pg27.mesaschool.co designates 1.2.3.4 as permitted sender) " +
  "smtp.mailfrom=squad_1@pg27.mesaschool.co; dmarc=pass header.from=mesaschool.co";

export class FakeMail implements Mailer {
  box: InMail[] = [];
  sent: { to: string; subject: string; text: string; html?: string }[] = [];
  read: number[] = [];
  broken = false;
  add(text: string, o: Partial<InMail> = {}) {
    const uid = this.box.length + 1;
    this.box.push({
      uid, messageId: `<m${uid}@x>`, from: ["squad_1@pg27.mesaschool.co"], subject: "Rules",
      date: new Date("2026-12-17T10:00:00Z"), text, authResults: GOOD_AUTH, automated: false, ...o,
    });
  }
  async fetchUnread() {
    if (this.broken) throw new Error("Gmail is down");
    return this.box.filter((m) => !this.read.includes(m.uid));
  }
  async markRead(uids: number[]) {
    this.read.push(...uids);
  }
  async send(m: { to: string; subject: string; text: string; html?: string }) {
    if (this.broken) throw new Error("Gmail is down");
    this.sent.push(m);
  }
}
