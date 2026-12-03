-- ============================================================================
-- LOCKED IN · Daily check-in answers (Omar 2026-12-04, CoachVault parity build 3)
-- ============================================================================
-- Habits become a coach-set daily check-in: some questions are still a tick, others have a typed answer ("Hit target" /
-- "Not today", "7-8h", "Solid", 11348). The answer lives beside the tick it already was:
--   habit_ticks.value   NULL  = a plain tick (every row written before today)
--                       text  = the answer: 'yes' / 'no', a choice id, or a number as text
-- A row still means "answered that day"; whether the answer counts as done is worked out from the client's question
-- list (client_habits) in the api. done_at (already there) later than local_date = filled in late.
-- Additive only: one nullable column. Nothing existing is changed or removed. Service-role only, as before.
begin;

alter table public.habit_ticks add column if not exists value text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'habit_ticks_value_len') then
    alter table public.habit_ticks add constraint habit_ticks_value_len check (value is null or length(value) between 1 and 40);
  end if;
end $$;
comment on column public.habit_ticks.value is
  'LOCKED IN daily check-in: the typed answer (yes / no, a choice id, a number as text). NULL = a plain tick.';

commit;

-- ── DOWN (manual, only if this migration must be reverted) ──
-- begin;
-- alter table public.habit_ticks drop constraint if exists habit_ticks_value_len;
-- alter table public.habit_ticks drop column if exists value;
-- commit;
