/**
 * Embedded copy of supabase/setup.sql so mobile and desktop can copy or export
 * the relay setup script without filesystem access. A test in this package
 * keeps this string identical to the repository file.
 */
export const CLOUD_SETUP_SQL = `-- Project Pita - optional Bring-Your-Own-Supabase relay setup.
-- Run this once in the SQL Editor of your own Supabase project.
--
-- Security model:
--   * Clients use ONLY the publishable key (sb_publishable_...).
--   * Every object is scoped to auth.uid() = user_id with RLS enabled.
--   * sync_changes is append-only (no update/delete grants or policies).
--   * The pita-media Storage bucket is private (public: false).
--   * Payloads are encrypted client-side before upload; this project is a blind relay.
--   * Clients sign in with Supabase Auth so auth.uid() is set on every request.
--
-- Object path convention for receipts/logos: <auth.uid()>/<sha256>.<ext>

-- ---------------------------------------------------------------------------
-- 1. Append-only sync log
-- ---------------------------------------------------------------------------
create table if not exists public.sync_changes (
  user_id uuid not null default auth.uid(),
  hlc text not null,
  table_name text not null,
  row_id text not null,
  column_name text not null,
  value_json text,
  origin_device_id text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, hlc, table_name, row_id, column_name)
);

create index if not exists idx_sync_changes_user_hlc
  on public.sync_changes (user_id, hlc);

alter table public.sync_changes enable row level security;
alter table public.sync_changes force row level security;

-- Append-only: authenticated users may select and insert their own rows only.
revoke all on public.sync_changes from public, anon, authenticated;
grant select, insert on public.sync_changes to authenticated;

drop policy if exists "sync_changes_select_own" on public.sync_changes;
create policy "sync_changes_select_own"
  on public.sync_changes
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "sync_changes_insert_own" on public.sync_changes;
create policy "sync_changes_insert_own"
  on public.sync_changes
  for insert
  to authenticated
  with check (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 2. Paginated pull RPC
-- ---------------------------------------------------------------------------
create or replace function public.pull_sync_changes(
  p_since_hlc text default null,
  p_limit int default 500
)
returns setof public.sync_changes
language sql
stable
security invoker
set search_path = public
as $$
  -- Page boundaries include every row that shares the boundary HLC, so a
  -- strict \`hlc > p_since_hlc\` cursor never skips sibling field deltas.
  with params as (
    select greatest(1, least(coalesce(p_limit, 500), 1000)) as lim
  ),
  boundary as (
    select s.hlc
    from public.sync_changes s, params
    where auth.uid() = s.user_id
      and (p_since_hlc is null or s.hlc > p_since_hlc)
    order by s.hlc asc, s.table_name asc, s.row_id asc, s.column_name asc
    limit 1 offset (select lim - 1 from params)
  )
  select s.*
  from public.sync_changes s
  where auth.uid() = s.user_id
    and (p_since_hlc is null or s.hlc > p_since_hlc)
    and (
      not exists (select 1 from boundary)
      or s.hlc <= (select hlc from boundary)
    )
  order by s.hlc asc, s.table_name asc, s.row_id asc, s.column_name asc;
$$;

revoke all on function public.pull_sync_changes(text, int) from public, anon;
grant execute on function public.pull_sync_changes(text, int) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Private Storage bucket for encrypted receipts and logos
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'pita-media',
  'pita-media',
  false,
  5242880,
  array['image/webp', 'image/png', 'image/jpeg', 'image/svg+xml']
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "pita_media_select_own" on storage.objects;
create policy "pita_media_select_own"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'pita-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "pita_media_insert_own" on storage.objects;
create policy "pita_media_insert_own"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'pita-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "pita_media_update_own" on storage.objects;
create policy "pita_media_update_own"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'pita-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'pita-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "pita_media_delete_own" on storage.objects;
create policy "pita_media_delete_own"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'pita-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
`;
