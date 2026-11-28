-- ============================================================================
-- LOCKED IN Coach media V1: video / voice-note / Loom feedback (Omar 2026-11-27)
-- Migration: 20261127120000_coach_media
--
-- ONE new table + ONE new PRIVATE storage bucket. No existing table, column,
-- row, constraint, index, policy, bucket or function is altered.
--
-- A row is one piece of feedback Omar sent a client from the check-in review:
-- a recorded / uploaded video, a voice note, or a Loom link. Files live in the
-- PRIVATE `coach-media` bucket at `<client_key>/<uuid>.<ext>`; the browser
-- uploads with a one-off signed upload URL (coachMediaUploadUrl) and the client
-- app plays it from a signed URL that expires (clientMediaList).
--   seen_at    first time the client pressed play (clientMediaSeen)
--   deleted_at Omar removed it (coachMediaDelete); the file is removed too
--
-- Written and read only by the `api` Edge Function (service role).
-- RLS on, default-deny (no policies). The bucket has no policies either.
-- Apply by hand (Supabase SQL editor). Do NOT `supabase db push`.
-- ============================================================================

begin;

create table if not exists public.coach_media (
  id            uuid primary key default gen_random_uuid(),
  client_key    text not null check (client_key ~ '^[a-z0-9_]{1,64}$'),
  kind          text not null check (kind in ('video', 'audio', 'loom')),
  storage_path  text unique,
  url           text check (url is null or length(url) <= 300),
  mime_type     text check (mime_type is null or length(mime_type) <= 40),
  bytes_size    bigint check (bytes_size is null or bytes_size >= 0),
  checkin_ts    text check (checkin_ts is null or length(checkin_ts) <= 64),
  week          integer,
  duration_sec  integer check (duration_sec is null or (duration_sec >= 0 and duration_sec <= 600)),
  created_at    timestamptz not null default now(),
  seen_at       timestamptz,
  deleted_at    timestamptz,
  constraint coach_media_source check (
    (kind = 'loom' and url is not null and storage_path is null) or
    (kind <> 'loom' and storage_path is not null and url is null)
  )
);

create index if not exists coach_media_client_idx
  on public.coach_media (client_key, created_at desc) where deleted_at is null;

alter table public.coach_media enable row level security;

-- PRIVATE bucket. 50 MB per file (= MEDIA_MAX_BYTES in the api; the Supabase
-- free-plan cap). Only these types can be uploaded.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('coach-media', 'coach-media', false, 52428800,
        array['video/mp4', 'video/quicktime', 'video/webm',
              'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/webm', 'audio/ogg'])
on conflict (id) do nothing;

commit;
