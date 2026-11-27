-- ============================================================================
-- LOCKED IN Newie payments V1 (Omar 2026-11-27)
-- Migration: 20261127120000_newie_payments
--
-- THREE new tables. No existing table, column, row, constraint, index, policy
-- or function is altered.
--
--   newie_events     every REST-hook call Newie makes (newieHook), raw jsonb +
--                    what we could pull out of it. client_key null = not matched
--                    to a client yet (listed for Omar on the dashboard).
--   client_payments  one row per client: status, last paid + amount, next due,
--                    ends, subscription, product. Rebuilt from newie_events.
--   newie_email_map  email -> client, set by Omar when he links an unmatched
--                    Newie email to a client (coachPaymentLink).
--
-- Written and read only by the `api` Edge Function (service role).
-- RLS on, default-deny (no policies), anon/authenticated revoked.
-- Apply by hand (Supabase SQL editor). Do NOT `supabase db push`.
-- ============================================================================

begin;

create table if not exists public.newie_events (
  id            bigserial primary key,
  received_at   timestamptz not null default now(),
  event         text check (event is null or length(event) <= 80),
  email         text check (email is null or length(email) <= 320),
  name          text check (name is null or length(name) <= 80),
  status        text check (status is null or status in ('paying', 'overdue', 'failed', 'paused', 'ended', 'unknown')),
  amount        numeric(12, 2),
  client_key    text check (client_key is null or client_key ~ '^[a-z0-9_]{1,64}$'),
  matched_by    text check (matched_by is null or matched_by in ('map', 'roster', 'account', 'intake', 'coach')),
  raw           jsonb not null default '{}'::jsonb,
  extracted     jsonb not null default '{}'::jsonb
);
create index if not exists newie_events_client_idx    on public.newie_events (client_key, id);
create index if not exists newie_events_unmatched_idx on public.newie_events (id desc) where client_key is null;
create index if not exists newie_events_email_idx     on public.newie_events (email);

create table if not exists public.client_payments (
  client_key        text primary key check (client_key ~ '^[a-z0-9_]{1,64}$'),
  status            text not null default 'unknown' check (status in ('paying', 'overdue', 'failed', 'paused', 'ended', 'unknown')),
  last_paid_at      timestamptz,
  last_amount       numeric(12, 2),
  currency          text check (currency is null or currency ~ '^[A-Z]{3}$'),
  next_due_at       timestamptz,
  ends_at           timestamptz,
  subscription_id   text check (subscription_id is null or length(subscription_id) <= 120),
  product           text check (product is null or length(product) <= 120),
  email             text check (email is null or length(email) <= 320),
  updated_at        timestamptz not null default now(),
  raw_last_event_id bigint references public.newie_events(id) on delete set null
);

create table if not exists public.newie_email_map (
  email       text primary key check (email = lower(email) and length(email) <= 320),
  client_key  text not null check (client_key ~ '^[a-z0-9_]{1,64}$'),
  created_at  timestamptz not null default now()
);

alter table public.newie_events    enable row level security;
alter table public.client_payments enable row level security;
alter table public.newie_email_map enable row level security;
revoke all on public.newie_events    from anon, authenticated;
revoke all on public.client_payments from anon, authenticated;
revoke all on public.newie_email_map from anon, authenticated;

commit;
