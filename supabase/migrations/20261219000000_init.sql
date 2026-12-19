-- EMG Fatigue Monitor: sessions, job queue, storage.
-- Apply with `supabase db push` or paste into the Supabase SQL editor.

create extension if not exists pgcrypto;

-- One row per recording (live capture or uploaded file).
create table if not exists public.sessions (
  id              uuid primary key default gen_random_uuid(),
  owner           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name            text not null check (length(name) between 1 and 200),
  muscle          text,
  notes           text,
  source          text not null check (source in ('live', 'upload')),
  storage_path    text not null,
  sample_rate_hz  double precision,
  duration_s      double precision,
  n_samples       integer,
  status          text not null default 'queued'
                  check (status in ('queued', 'processing', 'done', 'failed')),
  result          jsonb,
  error           text,
  created_at      timestamptz not null default now(),
  processed_at    timestamptz
);
create index if not exists sessions_owner_created_idx on public.sessions (owner, created_at desc);

-- Postgres job queue consumed by the Fly.io worker (SELECT ... FOR UPDATE SKIP LOCKED).
create table if not exists public.jobs (
  id           bigint generated always as identity primary key,
  session_id   uuid not null references public.sessions (id) on delete cascade,
  status       text not null default 'queued'
               check (status in ('queued', 'running', 'done', 'failed')),
  attempts     integer not null default 0,
  error        text,
  created_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz
);
create index if not exists jobs_queued_idx on public.jobs (created_at) where status = 'queued';

-- Every new session enqueues an analysis job.
create or replace function public.enqueue_session_job() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.jobs (session_id) values (new.id);
  return new;
end $$;

drop trigger if exists sessions_enqueue on public.sessions;
create trigger sessions_enqueue after insert on public.sessions
  for each row execute function public.enqueue_session_job();

-- Re-run analysis for one of your own sessions.
create or replace function public.requeue_session(p_session uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.sessions where id = p_session and owner = auth.uid()) then
    raise exception 'session not found';
  end if;
  update public.sessions set status = 'queued', error = null where id = p_session;
  insert into public.jobs (session_id) values (p_session);
end $$;
revoke all on function public.requeue_session(uuid) from public, anon;
grant execute on function public.requeue_session(uuid) to authenticated;

-- Worker: claim the oldest queued job atomically. Called with the service role / direct connection.
create or replace function public.claim_job() returns setof public.jobs
language sql as $$
  update public.jobs j
     set status = 'running', started_at = now(), attempts = attempts + 1
   where j.id = (select id from public.jobs
                  where status = 'queued'
                  order by created_at
                  for update skip locked
                  limit 1)
  returning j.*;
$$;
revoke all on function public.claim_job() from public, anon, authenticated;

-- Row level security: users see and manage only their own data.
alter table public.sessions enable row level security;
alter table public.jobs enable row level security;

drop policy if exists sessions_select on public.sessions;
drop policy if exists sessions_insert on public.sessions;
drop policy if exists sessions_update on public.sessions;
drop policy if exists sessions_delete on public.sessions;
create policy sessions_select on public.sessions for select to authenticated using (owner = auth.uid());
create policy sessions_insert on public.sessions for insert to authenticated
  with check (owner = auth.uid() and status = 'queued' and result is null);
create policy sessions_update on public.sessions for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());
create policy sessions_delete on public.sessions for delete to authenticated using (owner = auth.uid());

-- Clients may only rename / annotate; analysis columns are written by the worker.
revoke update on public.sessions from authenticated;
grant update (name, muscle, notes) on public.sessions to authenticated;

drop policy if exists jobs_select on public.jobs;
create policy jobs_select on public.jobs for select to authenticated
  using (exists (select 1 from public.sessions s where s.id = session_id and s.owner = auth.uid()));

-- Private bucket; objects live under <user id>/<session id>.csv
insert into storage.buckets (id, name, public)
values ('recordings', 'recordings', false)
on conflict (id) do nothing;

drop policy if exists recordings_insert on storage.objects;
drop policy if exists recordings_select on storage.objects;
drop policy if exists recordings_delete on storage.objects;
create policy recordings_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);
create policy recordings_select on storage.objects for select to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);
create policy recordings_delete on storage.objects for delete to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);
