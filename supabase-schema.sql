-- Run once in Supabase Dashboard > SQL Editor.
create table if not exists public.daftarkar_user_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.daftarkar_user_state enable row level security;

-- A signed-in user can read only their own backup/state row.
drop policy if exists "Users read own DaftarKar state" on public.daftarkar_user_state;
create policy "Users read own DaftarKar state"
  on public.daftarkar_user_state for select
  to authenticated
  using (auth.uid() = user_id);

-- A signed-in user can create only their own row.
drop policy if exists "Users insert own DaftarKar state" on public.daftarkar_user_state;
create policy "Users insert own DaftarKar state"
  on public.daftarkar_user_state for insert
  to authenticated
  with check (auth.uid() = user_id);

-- A signed-in user can update only their own row.
drop policy if exists "Users update own DaftarKar state" on public.daftarkar_user_state;
create policy "Users update own DaftarKar state"
  on public.daftarkar_user_state for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
