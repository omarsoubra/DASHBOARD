-- ============================================================================
-- LOCKED IN Habits + day streak + weekly score (Omar 2026-11-27, CoachVault parity)
-- Migration: 20261127120300_habits
--
-- TWO new tables. No existing table, column, row, constraint, index, policy or
-- function is altered.
--
--   client_habits  one row per client: the coach's habit list for that client
--                  (habitsCoachSet). No row = the fleet default list in the API.
--   habit_ticks    one row per (client, Sydney local date, habit) the client
--                  ticked in the app (habitTick). Unticking deletes the row.
--
-- Written and read only by the `api` Edge Function (service role).
-- RLS on, default-deny (no policies).
-- Apply by hand (Supabase SQL editor). Do NOT `supabase db push`.
-- ============================================================================

begin;

create table if not exists public.client_habits (
  client_id    uuid primary key references public.clients(id) on delete cascade,
  client_key   text not null check (client_key ~ '^[a-z0-9_]{1,64}$'),
  habits       jsonb not null default '[]'::jsonb
               check (jsonb_typeof(habits) = 'array' and jsonb_array_length(habits) <= 10),
  updated_at   timestamptz not null default now()
);

create table if not exists public.habit_ticks (
  id           bigserial primary key,
  client_id    uuid not null references public.clients(id) on delete cascade,
  client_key   text not null check (client_key ~ '^[a-z0-9_]{1,64}$'),
  local_date   date not null,
  habit_id     text not null check (habit_id ~ '^[a-z0-9_]{1,24}$'),
  done_at      timestamptz not null default now(),
  constraint habit_ticks_one_per_day unique (client_id, local_date, habit_id)
);

create index if not exists habit_ticks_date_idx on public.habit_ticks (local_date);

comment on table public.client_habits is
  'LOCKED IN habits: the coach-set daily habit list per client [{id, label, when: morning|later}]. No row = fleet default. Service-role only.';
comment on table public.habit_ticks is
  'LOCKED IN habits: a habit the client ticked on a Sydney local date. Unique per client/date/habit; untick deletes. Service-role only.';

alter table public.client_habits enable row level security;
alter table public.habit_ticks enable row level security;
revoke all on public.client_habits from anon, authenticated;
revoke all on public.habit_ticks from anon, authenticated;

commit;

-- ── DOWN (manual, only if this migration must be reverted) ──────────────────
-- begin;
-- drop table if exists public.habit_ticks;
-- drop table if exists public.client_habits;
-- commit;
