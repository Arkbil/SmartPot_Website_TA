-- Run in the Smart Pot Supabase SQL Editor.
begin;

create table if not exists public.smartpot_manual_height (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  measured_at timestamptz not null,
  height_a_cm numeric(6, 2) check (height_a_cm between 0 and 9999.99),
  height_b_cm numeric(6, 2) check (height_b_cm between 0 and 9999.99),
  check (height_a_cm is not null or height_b_cm is not null)
);

create index if not exists smartpot_manual_height_user_time
  on public.smartpot_manual_height (user_id, measured_at desc, id desc);
alter table public.smartpot_manual_height enable row level security;
revoke all on public.smartpot_manual_height from public, anon, authenticated;
grant select on public.smartpot_manual_height to authenticated;
grant insert (measured_at, height_a_cm, height_b_cm)
  on public.smartpot_manual_height to authenticated;

drop policy if exists smartpot_manual_height_read on public.smartpot_manual_height;
create policy smartpot_manual_height_read on public.smartpot_manual_height
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists smartpot_manual_height_insert on public.smartpot_manual_height;
create policy smartpot_manual_height_insert on public.smartpot_manual_height
  for insert to authenticated with check (user_id = (select auth.uid()));

notify pgrst, 'reload schema';
commit;
