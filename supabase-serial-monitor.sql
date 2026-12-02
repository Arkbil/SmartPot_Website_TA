-- Run once in the SQL Editor of the Smart Pot project.
begin;

create table if not exists public.smartpot_serial_log (
  id smallint primary key check (id = 1),
  logged_at timestamptz not null,
  content text not null check (octet_length(content) between 1 and 2048)
);

alter table public.smartpot_serial_log enable row level security;
revoke all on public.smartpot_serial_log from public, anon, authenticated;
grant select on public.smartpot_serial_log to authenticated;
drop policy if exists smartpot_serial_read on public.smartpot_serial_log;
create policy smartpot_serial_read on public.smartpot_serial_log
  for select to authenticated using (true);

-- The device uses the project's existing publishable key. Its only operation
-- is a size-limited, rate-limited replacement of one diagnostic snapshot.
create or replace function public.smartpot_publish_serial_log(log_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if log_text is null or octet_length(log_text) not between 1 and 2048 then
    raise exception 'Invalid diagnostic snapshot size' using errcode = '22023';
  end if;

  insert into public.smartpot_serial_log as existing (id, logged_at, content)
  values (1, statement_timestamp(), log_text)
  on conflict (id) do update
    set logged_at = excluded.logged_at, content = excluded.content
    where existing.logged_at <= statement_timestamp() - interval '5 seconds';
end;
$$;

revoke all on function public.smartpot_publish_serial_log(text) from public, anon, authenticated;
grant execute on function public.smartpot_publish_serial_log(text) to anon;
notify pgrst, 'reload schema';
commit;
