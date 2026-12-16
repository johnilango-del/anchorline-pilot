export type RunKind = "evening" | "midnight";

/** Something Karthik asked for in plain words. The AI must follow it when buying and selling. */
export interface Instruction {
  id: string; // e.g. v3-1: first instruction added in version 3
  text: string;
  quote: string;
  applies_to: "buy" | "sell" | "both";
  /** Carried out at the next trading run, then finished. */
  once: boolean;
  /** Handled by code, not by the AI. */
  sell_everything: boolean;
  email_subject: string;
  email_date: string;
}

export interface InstructionSkip { symbol: string; instruction: string; reason: string }

export interface Rules {
  id?: number;
  version: number;
  instructions: Instruction[];
  completed_slot?: string | null;
  created_at?: string;
  max_position_pct: number;
  min_cash_pct: number;
  max_hold_trading_days: number;
  max_new_positions_per_run: number;
  blocked_symbols: string[];
  allowed_symbols_only: string[];
  blocked_sources: string[];
  paused: boolean;
  origin?: "default" | "email" | "system";
  email_message_id?: string | null;
  email_date?: string | null;
  email_subject?: string | null;
  quoted_change?: string | null;
  change_summary?: string | null;
}

export type TradeStatus =
  | "submitting" | "pending" | "open" | "closing" | "closed" | "cancelled" | "failed";

export interface Trade {
  id: number;
  created_at: string;
  run_id: number | null;
  slot: string;
  trading_day: string;
  symbol: string;
  status: TradeStatus;
  qty: number;
  est_price: number;
  news_url: string;
  news_headline: string;
  news_source: string;
  news_published_at: string | null;
  reason: string;
  confidence: number;
  trust_at_entry: number;
  entry_client_id: string;
  entry_order_id: string | null;
  entry_price: number | null;
  entry_time: string | null;
  sell_attempts: number;
  exit_client_id: string | null;
  exit_order_id: string | null;
  exit_ordered_at: string | null;
  exit_qty: number;
  exit_value: number;
  exit_price: number | null;
  exit_time: string | null;
  exit_reason: string | null;
  closed_at: string | null;
  pnl: number | null;
  pnl_pct: number | null;
  trust_applied: boolean;
  trust_after: number | null;
  note: string | null;
}

export interface SourceRow { name: string; trust_score: number; wins: number; losses: number }

export interface Run {
  id: number;
  kind: RunKind;
  slot: string;
  started_at: string;
  finished_at: string | null;
  status: "running" | "ok" | "partial" | "failed";
  error_text: string | null;
  notes: string[];
  no_trade_reason: string | null;
  news_until: string | null;
  report_sent_at: string | null;
  email_checked_at: string | null;
  instruction_skips: InstructionSkip[];
}

export interface EmailRow {
  id: number;
  message_id: string;
  from_address: string;
  subject: string | null;
  received_at: string | null;
  processed_at: string;
  from_control_sender: boolean;
  status: string;
  detail: string | null;
  reply_sent: boolean;
  attempts: number;
}

export interface Snapshot {
  id: number;
  created_at: string;
  equity: number;
  cash: number;
  positions_value: number;
  total_pnl: number;
  positions: { symbol: string; qty: number; avg_price: number; price: number; value: number; pnl: number }[];
}

export interface CostRow {
  id: number; created_at: string; purpose: string; model: string;
  input_tokens: number; output_tokens: number; est_cost_usd: number;
}

export interface NewsItem {
  symbol: string;
  headline: string;
  summary: string;
  source: string;
  url: string;
  published_at: string;
}

export interface Candidate extends NewsItem {
  id: string;
  price: number;
  change_pct: number | null;
  event: string | null;
}

/** Everything one run needs to know, passed from step to step. */
export interface RunContext {
  kind: RunKind;
  runId: number;
  slot: string;
  today: string; // New York date
  now: () => Date;
  deadline: number; // ms; slow optional work stops after this
  mail: Mailer;
  notes: string[];
  errors: string[];
  noTradeReason: string | null;
  newsUntil: string | null;
  emailCheckedAt: string | null;
  instructionSkips: InstructionSkip[];
  /** A genuine email from Karthik is waiting but could not be processed: do not buy until it is. */
  karthikWaiting: boolean;
  /** The AI could not apply his instructions to the stocks held, so one-time ones stay open. */
  reviewFailed: boolean;
}

export interface InMail {
  uid: number;
  messageId: string;
  from: string[];
  subject: string;
  date: Date;
  text: string;
  authResults: string | null; // only the topmost header, the one Gmail itself adds
  automated: boolean;
}

export interface Mailer {
  fetchUnread(controlSender: string): Promise<InMail[]>;
  markRead(uids: number[]): Promise<void>;
  send(m: { to: string; subject: string; text: string; html?: string; inReplyTo?: string }): Promise<void>;
}
