# SiPadel — Sistem Informasi Padel

Aplikasi web untuk bisnis padel multi-cabang: landing page, info cabang & fasilitas (termasuk restoran), jadwal lapangan real-time, booking lapangan online, sewa peralatan, dan sewa pelatih pendamping — plus dashboard admin.

## Menjalankan

Butuh **Node.js 22.13+** (memakai SQLite bawaan Node, tidak perlu install database).

```bash
npm install
npm start          # http://localhost:3000
npm test           # menjalankan test API
npm run reset-db   # hapus database (data contoh dibuat ulang saat start)
```

Dashboard admin: `http://localhost:3000/admin` — password default `admin123`.

### Konfigurasi (environment variable)

| Variabel | Default | Keterangan |
|---|---|---|
| `PORT` | `3000` | Port server |
| `ADMIN_PASSWORD` | `admin123` | **Wajib diganti** di produksi |
| `DB_FILE` | `data/sipadel.db` | Lokasi file SQLite |
| `HOLD_MINUTES` | `30` | Booking belum dibayar hangus setelah N menit |
| `CANCEL_MIN_HOURS` | `24` | Batas minimal pembatalan booking yang sudah dibayar |
| `BOOKING_WINDOW_DAYS` | `30` | Booking maksimal N hari ke depan |
| `PAYMENT_SIMULATION` | `true` | Tombol bayar simulasi (matikan setelah ada payment gateway) |
| `SEED_DEMO_BOOKINGS` | `true` | Isi booking contoh 7 hari ke depan saat database baru |

## Halaman

| URL | Fungsi |
|---|---|
| `/` | Landing page: tentang padel, layanan, cabang, cara booking, FAQ |
| `/cabang` | Daftar cabang + tabel perbandingan fasilitas |
| `/cabang-detail?c=kemang` | Detail cabang: lapangan & harga, fasilitas, restoran & menu, pelatih, peralatan |
| `/jadwal` | Jadwal per cabang per tanggal (grid lapangan × jam + ketersediaan pelatih) |
| `/booking` | Booking lapangan + pelatih + peralatan dalam satu checkout |
| `/peralatan` | Katalog sewa peralatan + cek stok per jam |
| `/pelatih` | Profil pelatih + cek ketersediaan |
| `/cek-booking` | Cek status, bayar, batalkan booking (kode + no. HP) |
| `/admin` | Dashboard: KPI, okupansi per cabang, daftar booking, ubah status |

## Aturan bisnis yang sudah diterapkan

- **Anti double booking**: lapangan & pelatih dicek tumpang-tindih jam di dalam transaksi database.
- **Harga peak**: Senin–Jumat mulai 17.00 serta Sabtu–Minggu seharian; booking lintas jam dihitung per jam.
- **Stok peralatan per jam**: stok dikurangi sesuai sewa lain yang jamnya beririsan.
- **Jadwal kerja pelatih**: hari & jam kerja dicek otomatis.
- **Hold pembayaran**: booking `pending` otomatis `expired` setelah 30 menit dan slot dilepas.
- **Pembatalan**: belum bayar → kapan saja; sudah bayar → minimal 24 jam sebelum main.
- **Privasi**: jadwal publik tidak menampilkan nama pemesan; cek booking butuh kode + no. HP.
- Status booking: `pending → paid → completed`, atau `cancelled` / `expired`.

## Struktur

```
server.js            entry point
src/app.js           route Express (API publik & admin)
src/services.js      logika bisnis: harga, ketersediaan, booking
src/db.js            skema SQLite
src/seed.js          data contoh cabang/lapangan/menu/pelatih/peralatan
public/              frontend (HTML + CSS + JS tanpa build step)
test/api.test.js     test API (node:test)
```

> Semua data cabang, alamat, harga, dan pelatih adalah **contoh fiktif** — ganti di `src/seed.js` atau lewat database.
