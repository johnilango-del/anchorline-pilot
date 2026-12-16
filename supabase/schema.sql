-- Anchorline Capital pilot: database setup.
-- Paste this whole file into the Supabase SQL Editor and press Run. Safe to run twice.

create table if not exists runs (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('evening', 'midnight')),
  slot text not null,                       -- e.g. 2026-12-17-evening (New York date)
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running', 'ok', 'partial', 'failed')),
  error_text text,
  notes jsonb not null default '[]',        -- plain-English log of what happened
  no_trade_reason text,
  news_until timestamptz,                   -- news was read up to this moment
  report_sent_at timestamptz,
  email_checked_at timestamptz,             -- the inbox was read successfully at this moment
  instruction_skips jsonb not null default '[]'  -- stocks skipped because of Karthik's instructions
);
create index if not exists runs_started_idx on runs (started_at desc);
-- Only one run can be in progress at a time (Vercel may occasionally fire a job twice).
create unique index if not exists runs_one_at_a_time on runs (status) where status = 'running';

create table if not exists trades (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  run_id bigint references runs (id),
  slot text not null,
  trading_day date not null,
  symbol text not null,
  status text not null default 'submitting'
    check (status in ('submitting', 'pending', 'open', 'closing', 'closed', 'cancelled', 'failed')),
  qty numeric not null check (qty > 0),
  est_price numeric not null,
  -- why we bought: no news link, no trade
  news_url text not null check (news_url ~ '^https?://'),
  news_headline text not null,
  news_source text not null,
  news_published_at timestamptz,
  reason text not null check (length(reason) > 0),
  confidence numeric not null,
  trust_at_entry numeric not null,
  -- buy order
  entry_client_id text not null unique,
  entry_order_id text,
  entry_price numeric,
  entry_time timestamptz,
  -- sell order
  sell_attempts int not null default 0,
  exit_client_id text,
  exit_order_id text,
  exit_ordered_at timestamptz,
  exit_qty numeric not null default 0,
  exit_value numeric not null default 0,
  exit_price numeric,
  exit_time timestamptz,
  exit_reason text,
  closed_at timestamptz,                    -- when the system recorded the completed trade
  pnl numeric,
  pnl_pct numeric,
  trust_applied boolean not null default false,
  trust_after numeric,
  note text,
  unique (slot, symbol)
);
create index if not exists trades_status_idx on trades (status);
create index if not exists trades_created_idx on trades (created_at desc);
create index if not exists trades_closed_idx on trades (closed_at desc);

create table if not exists sources (
  name text primary key,
  trust_score numeric not null default 0.5 check (trust_score between 0.1 and 1.0),
  wins int not null default 0,
  losses int not null default 0,
  updated_at timestamptz not null default now()
);

-- Every row is a complete, numbered version of the rules, including Karthik's standing
-- instructions in plain words. The newest row is the one in force; old rows are the history.
create table if not exists rules (
  id bigint generated always as identity primary key,
  version int not null unique,
  created_at timestamptz not null default now(),
  max_position_pct numeric not null default 10,
  min_cash_pct numeric not null default 10,
  max_hold_trading_days int not null default 3,
  max_new_positions_per_run int not null default 6,
  blocked_symbols text[] not null default '{}',
  allowed_symbols_only text[] not null default '{}',
  blocked_sources text[] not null default '{}',
  paused boolean not null default false,
  instructions jsonb not null default '[]',
  completed_slot text,                      -- set when a run finished a one-time instruction
  origin text not null default 'default' check (origin in ('default', 'email', 'system')),
  email_message_id text unique,
  email_date timestamptz,
  email_subject text,
  quoted_change text,
  change_summary text
);

create table if not exists emails (
  id bigint generated always as identity primary key,
  message_id text not null unique,
  from_address text not null,
  subject text,
  received_at timestamptz,
  processed_at timestamptz not null default now(),
  from_control_sender boolean not null default false,
  status text not null,                     -- applied / partly applied / not applied / ignored / error
  detail text,
  reply_sent boolean not null default false
);
-- How many runs have tried to process this email (added separately so re-running this file updates an older setup).
alter table emails add column if not exists attempts int not null default 1;
create index if not exists emails_processed_idx on emails (processed_at desc);

create table if not exists snapshots (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  run_id bigint references runs (id),
  equity numeric not null,
  cash numeric not null,
  positions_value numeric not null,
  total_pnl numeric not null,
  positions jsonb not null default '[]'
);
create index if not exists snapshots_created_idx on snapshots (created_at desc);

create table if not exists costs (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  run_id bigint references runs (id),
  purpose text not null,
  model text not null,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  est_cost_usd numeric not null default 0
);
create index if not exists costs_created_idx on costs (created_at desc);

-- Starting rules and news sources.
insert into rules (version, change_summary)
  select 1, 'Starting rules for the pilot' where not exists (select 1 from rules);
insert into sources (name) values ('Benzinga'), ('SEC EDGAR') on conflict (name) do nothing;

-- Lock the tables: only the server's secret key can read or write them.
alter table runs enable row level security;
alter table trades enable row level security;
alter table sources enable row level security;
alter table rules enable row level security;
alter table emails enable row level security;
alter table snapshots enable row level security;
alter table costs enable row level security;
grant usage on schema public to service_role;
grant select, insert, update, delete on runs, trades, sources, rules, emails, snapshots, costs to service_role;
grant usage, select on all sequences in schema public to service_role;
