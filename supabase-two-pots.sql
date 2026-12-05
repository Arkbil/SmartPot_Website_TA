-- Requires the existing Smart Pot schema and supabase-setup.sql.
-- The first sensor retains the historical column name for compatibility.
begin;

alter table public.smartpot_logs
  alter column kelembapan_tanah drop not null,
  alter column jarak_air drop not null,
  add column if not exists kelembapan_tanah_2 integer
    check (kelembapan_tanah_2 between 0 and 100),
  add column if not exists suhu_tanah_2 real
    check (suhu_tanah_2 between -55 and 125),
  add column if not exists intensitas_cahaya_2 real
    check (intensitas_cahaya_2 >= 0),
  add column if not exists jarak_lampu_1 real
    check (jarak_lampu_1 between 2 and 400),
  add column if not exists jarak_lampu_2 real
    check (jarak_lampu_2 between 2 and 400);

comment on column public.smartpot_logs.jarak_lampu_1 is 'Pot A: distance from lamp sensor 1 to the detected target in cm.';
comment on column public.smartpot_logs.jarak_lampu_2 is 'Pot B: distance from lamp sensor 2 to the detected target in cm.';
notify pgrst, 'reload schema';
commit;
