-- ============================================================================
-- LOCKED IN Community V1 (Omar 2026-11-27, CoachVault parity)
-- Migration: 20261127120200_community
--
-- FIVE new tables. No existing table, column, row, constraint, index, policy or
-- function is altered.
--
--   community_members    one row per client who has been asked: opted in or not,
--                        the name shown (First name + last initial, set by the
--                        server from clients.display_name, never typed by the
--                        client) and the coach's visible switch.
--   community_posts      coach announcements / wins, and client wins (text only)
--                        when the coach has turned "clients can post" on.
--   community_comments   comments on a post (coach or opted-in client).
--   community_reactions  one like per person per post. Never shown with names.
--   community_settings   one row (id = 1): clients can post (default off), the
--                        prize line (empty by default), the coach's shown name.
--
-- PRIVACY: a client appears to other clients ONLY while opted_in = true and
-- visible = true. Enforced by the api Edge Function at read time, so switching a
-- client off hides their past posts and comments too. Weight, photos and plan
-- data are never stored here and never returned by the community actions.
--
-- Deletes are soft (deleted_at) so the coach can see what was removed and why.
--
-- Written and read only by the `api` Edge Function (service role).
-- RLS on, default-deny (no policies).
-- Apply by hand (Supabase SQL editor). Do NOT `supabase db push`.
-- ============================================================================

begin;

create table if not exists public.community_members (
  client_key    text primary key check (client_key ~ '^[a-z0-9_]{1,64}$'),
  display_name  text not null default '' check (length(display_name) <= 40),
  opted_in      boolean not null default false,
  asked_at      timestamptz not null default now(),
  opted_at      timestamptz,
  visible       boolean not null default true,      -- coach switch; false hides them from every other client
  hidden_at     timestamptz,
  updated_at    timestamptz not null default now()
);

create table if not exists public.community_posts (
  id            bigserial primary key,
  author_kind   text not null check (author_kind in ('coach', 'client')),
  client_key    text check (client_key is null or client_key ~ '^[a-z0-9_]{1,64}$'),
  kind          text not null check (kind in ('announcement', 'win')),
  body          text not null check (length(body) between 1 and 1000),
  created_at    timestamptz not null default now(),
  reviewed_at   timestamptz,                         -- coach has seen a client post
  deleted_at    timestamptz,
  deleted_by    text check (deleted_by is null or deleted_by in ('coach', 'author')),
  check ((author_kind = 'coach' and client_key is null) or (author_kind = 'client' and client_key is not null and kind = 'win'))
);
create index if not exists community_posts_created_idx on public.community_posts (created_at desc);

create table if not exists public.community_comments (
  id            bigserial primary key,
  post_id       bigint not null references public.community_posts(id) on delete cascade,
  author_kind   text not null check (author_kind in ('coach', 'client')),
  client_key    text check (client_key is null or client_key ~ '^[a-z0-9_]{1,64}$'),
  body          text not null check (length(body) between 1 and 500),
  created_at    timestamptz not null default now(),
  reviewed_at   timestamptz,
  deleted_at    timestamptz,
  deleted_by    text check (deleted_by is null or deleted_by in ('coach', 'author')),
  check ((author_kind = 'coach' and client_key is null) or (author_kind = 'client' and client_key is not null))
);
create index if not exists community_comments_post_idx on public.community_comments (post_id, created_at);

create table if not exists public.community_reactions (
  post_id       bigint not null references public.community_posts(id) on delete cascade,
  client_key    text not null check (client_key ~ '^[a-z0-9_]{1,64}$'),
  created_at    timestamptz not null default now(),
  primary key (post_id, client_key)
);

create table if not exists public.community_settings (
  id                 int primary key default 1 check (id = 1),
  clients_can_post   boolean not null default false,
  prize_text         text not null default '' check (length(prize_text) <= 160),
  coach_name         text not null default 'Omar' check (length(coach_name) between 1 and 40),
  updated_at         timestamptz not null default now()
);
insert into public.community_settings (id) values (1) on conflict (id) do nothing;

alter table public.community_members   enable row level security;
alter table public.community_posts     enable row level security;
alter table public.community_comments  enable row level security;
alter table public.community_reactions enable row level security;
alter table public.community_settings  enable row level security;

commit;
