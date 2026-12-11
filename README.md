# IoT Smart Pot — Render Web Service

Repository deployment khusus untuk dashboard IoT Smart Pot. Website memakai Supabase untuk autentikasi, kontrol LED, dan pembacaan telemetri.

Dashboard mendukung kontrol manual 0–100% melalui slider atau input angka, serta mode otomatis berdasarkan HST. Pot A dan Pot B masing-masing menampilkan kelembapan tanah, suhu tanah, lux, jarak lampu, dan tinggi tanaman. Kartu dan tabel 30 log terbaru diperbarui setiap 2 detik. Grafik mengambil log setiap 30 detik dan menampilkan rata-rata bacaan valid per sensor dan pot dalam 30 jendela terakhir yang sudah selesai (15 menit). Jendela tanpa bacaan valid tampil sebagai celah. Interval penyimpanan mengikuti POST perangkat.

## Supabase

Untuk proyek yang sudah mendukung dua pot, jalankan [supabase-plant-height.sql](supabase-plant-height.sql) melalui **Supabase Dashboard → SQL Editor**. Untuk skema Smart Pot lama, jalankan `supabase-setup.sql` dan `supabase-two-pots.sql` terlebih dahulu.

Dashboard mengestimasi tinggi tiap pot dengan rumus `max(0, 55 − jarak_lampu)` dalam cm. Rumus memakai jarak yang diterima dari ESP32, termasuk offset jika sudah diterapkan firmware. Pot tanpa bacaan jarak valid tampil sebagai **Belum ada data**.

CSV mencatat estimasi pada `tinggi_tanaman_1_cm` dan `tinggi_tanaman_2_cm`, serta acuan 55 cm. Nilai asli kolom Supabase `tinggi_tanaman_1` dan `tinggi_tanaman_2` tetap tersedia di kolom CSV yang berakhiran `_firmware_cm`. Kolom `tinggi_tanaman` tetap tersedia sebagai riwayat.

## Ekspor CSV

Pilihan **Semua data eksperimen** mengambil log dari checkpoint 11 Desember 2026 pukul 20:47:31 WIB hingga ekspor dimulai. Rentang cepat dan rentang manual memakai checkpoint yang sama sebagai batas paling awal. Waktu mulai termasuk dalam ekspor dan waktu akhir menjadi batas eksklusif. Website mengambil log per halaman hingga selesai.

Satu baris CSV mewakili satu log Supabase. Kolom perlakuan mencatat penetapan Pot A sebagai pembanding dan Pot B sebagai perlakuan. Bacaan sensor yang kosong diberi status `tidak_tersedia`; angka 0 tetap disimpan sebagai angka dengan status `ada`. Kolom `jeda_dari_log_sebelumnya_detik` memakai selisih timestamp penyimpanan antarbaris, dalam resolusi milidetik. Baris paling lama di dalam ekspor tidak memiliki pembanding sehingga jedanya kosong.

## Log ESP32 lewat Wi-Fi

Jalankan [supabase-serial-history.sql](supabase-serial-history.sql) setelah `supabase-serial-monitor.sql`, lalu pasang firmware yang mendukung histori log. Setelah login, buka **Serial Monitor**. Log terbaru muncul otomatis dan tombol **Muat log lebih lama** memuat halaman sebelumnya. Baris `[SENSOR]` memuat ADC, kelembapan, suhu, lux, dan jarak lampu dari kedua pot. Cuplikan lama terakhir ikut disimpan saat batch pertama masuk.

ESP32 mencoba ulang batch yang gagal. Saat antrean RAM penuh, jumlah pesan yang terlewat dilaporkan setelah koneksi pulih. Pesan sebelum firmware berjalan dan keluaran langsung dari pustaka sistem tersedia lewat serial lokal.

## Pengukuran tinggi manual

Jalankan [supabase-manual-height.sql](supabase-manual-height.sql). Setelah login, buka **Catat tinggi manual** di bawah grafik tinggi tanaman. Isi tinggi satu atau kedua pot dalam cm dan sesuaikan waktu ukur dalam WIB. Riwayat dan CSV manual tersedia di panel yang sama, terpisah dari estimasi ultrasonik. Setiap akun hanya bisa membaca catatannya sendiri.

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
