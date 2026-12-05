# IoT Smart Pot — Render Web Service

Repository deployment khusus untuk dashboard IoT Smart Pot. Website memakai Supabase untuk autentikasi, kontrol LED, dan pembacaan telemetri.

Dashboard mendukung kontrol manual 0–100%, mode otomatis berdasarkan HST, serta grafik dan ekspor CSV. Pot A (tanpa far-red) dan Pot B (dengan far-red) masing-masing menampilkan kelembapan tanah, suhu tanah, lux, dan jarak dari lampu.

## Supabase

Untuk skema Smart Pot lama, jalankan `supabase-setup.sql` lalu `supabase-two-pots.sql` melalui **Supabase Dashboard > SQL Editor**. Migrasi mempertahankan log historis.

## Jalankan lokal

```bash
npm start
```

Buka `http://localhost:3000`.

## Konfigurasi manual Render

| Pengaturan | Nilai |
|---|---|
| Service Type | Web Service |
| Runtime | Node |
| Build Command | `npm install` |
| Start Command | `npm start` |
| Health Check Path | `/health` |

Tidak perlu environment variable untuk konfigurasi saat ini. Frontend menggunakan Supabase Publishable Key dan keamanannya dikendalikan oleh Row Level Security Supabase.
