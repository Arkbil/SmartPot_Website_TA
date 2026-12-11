-- Run after supabase-serial-monitor.sql in the Smart Pot SQL Editor.
begin;

create table if not exists public.smartpot_serial_history (
  id bigint generated always as identity primary key,
  batch_key text not null unique,
  logged_at timestamptz not null default statement_timestamp(),
  content text not null check (octet_length(content) between 1 and 4096)
);

alter table public.smartpot_serial_history enable row level security;
revoke all on public.smartpot_serial_history from public, anon, authenticated;
grant select on public.smartpot_serial_history to authenticated;
drop policy if exists smartpot_serial_history_read on public.smartpot_serial_history;
create policy smartpot_serial_history_read on public.smartpot_serial_history
  for select to authenticated using (true);

create or replace function public.smartpot_append_serial_log(batch_id text, log_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if batch_id is null or batch_id !~ '^[0-9a-f]{32}$'
    or log_text is null or octet_length(log_text) not between 1 and 4096 then
    raise exception 'Invalid serial log batch' using errcode = '22023';
  end if;

  -- Serialize writes so the increasing cursor also follows commit order.
  perform pg_catalog.pg_advisory_xact_lock(1729146);
  if exists (select 1 from public.smartpot_serial_history where batch_key = batch_id) then
    return;
  end if;
  if not exists (select 1 from public.smartpot_serial_history) then
    insert into public.smartpot_serial_history (batch_key, logged_at, content)
    select 'legacy-snapshot', logged_at, content from public.smartpot_serial_log where id = 1;
  end if;
  if (
    select logged_at from public.smartpot_serial_history
    where batch_key <> 'legacy-snapshot' order by id desc limit 1
  ) > statement_timestamp() - interval '5 seconds' then
    raise exception 'Retry serial log batch after five seconds' using errcode = 'PT429';
  end if;

  insert into public.smartpot_serial_history (batch_key, content) values (batch_id, log_text);
end;
$$;

revoke all on function public.smartpot_append_serial_log(text, text) from public, anon, authenticated;
grant execute on function public.smartpot_append_serial_log(text, text) to anon;
notify pgrst, 'reload schema';
commit;
