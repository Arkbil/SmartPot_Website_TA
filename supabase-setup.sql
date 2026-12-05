-- Jalankan di Supabase Dashboard > SQL Editor sebelum firmware baru diaktifkan.
-- Skrip bersifat idempotent dan mempertahankan data lama.

alter table public.led_settings
  add column if not exists mode text not null default 'manual'
    check (mode in ('manual', 'hst')),
  add column if not exists planting_date date;

alter table public.smartpot_logs
  add column if not exists suhu_tanah real
    check (suhu_tanah is null or suhu_tanah between -55 and 125),
  add column if not exists intensitas_cahaya real
    check (intensitas_cahaya is null or intensitas_cahaya >= 0),
  add column if not exists jarak_tajuk_tengah real
    check (jarak_tajuk_tengah is null or jarak_tajuk_tengah >= 0),
  add column if not exists jarak_tajuk_depan real
    check (jarak_tajuk_depan is null or jarak_tajuk_depan >= 0),
  add column if not exists jarak_tajuk_belakang real
    check (jarak_tajuk_belakang is null or jarak_tajuk_belakang >= 0),
  add column if not exists jarak_tajuk_kiri real
    check (jarak_tajuk_kiri is null or jarak_tajuk_kiri >= 0),
  add column if not exists jarak_tajuk_kanan real
    check (jarak_tajuk_kanan is null or jarak_tajuk_kanan >= 0),
  add column if not exists tinggi_tanaman real
    check (tinggi_tanaman is null or tinggi_tanaman >= 0),
  add column if not exists hst integer
    check (hst is null or hst >= 1),
  add column if not exists fase_tanaman text,
  add column if not exists mode_led text;

grant select on public.led_settings to anon;
grant select, insert on public.smartpot_logs to anon;
