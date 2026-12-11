-- Apply after supabase-setup.sql and supabase-two-pots.sql.
begin;

alter table public.smartpot_logs
  add column if not exists tinggi_tanaman_1 numeric,
  add column if not exists tinggi_tanaman_2 numeric,
  drop constraint if exists smartpot_logs_jarak_lampu_1_check,
  add constraint smartpot_logs_jarak_lampu_1_check
    check (jarak_lampu_1 between 0 and 400);

comment on column public.smartpot_logs.tinggi_tanaman_1 is 'Plant height reported by firmware for Pot A, in cm.';
comment on column public.smartpot_logs.tinggi_tanaman_2 is 'Plant height reported by firmware for Pot B, in cm.';

notify pgrst, 'reload schema';
commit;
