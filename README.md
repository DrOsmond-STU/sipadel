# SiPadel — Sistem Informasi Padel

Aplikasi web untuk bisnis padel multi-cabang: landing page, info cabang & fasilitas (termasuk restoran), jadwal lapangan real-time, booking lapangan online, sewa peralatan, sewa pelatih pendamping, dan pemesanan restoran (F&B) — plus dashboard admin dengan papan dapur.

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
| `APP_BASE_URL` | (kosong) | URL publik aplikasi, mis. `https://sipadel.semestateknologiutama.com` — dipakai untuk tautan e-tiket di WhatsApp & isi QR |
| `PAYMENT_PROVIDER` | `simulation` | `simulation` (demo, ada tombol "simulasikan lunas") atau `midtrans` (QRIS & Virtual Account sungguhan) |
| `MIDTRANS_SERVER_KEY` | (kosong) | Server key Midtrans — wajib bila `PAYMENT_PROVIDER=midtrans` |
| `MIDTRANS_IS_PRODUCTION` | `false` | `true` untuk akun Midtrans produksi, `false` untuk sandbox |
| `WA_PROVIDER` | `log` | `log` (pesan WhatsApp hanya dicatat, terlihat di admin tab WhatsApp) atau `fonnte` (kirim otomatis) |
| `FONNTE_TOKEN` | (kosong) | Token perangkat Fonnte — wajib bila `WA_PROVIDER=fonnte` |
| `WA_REMINDER_HOURS` | `3` | Pengingat WhatsApp dikirim N jam sebelum jadwal main |
| `RESCHEDULE_MIN_HOURS` | `12` | Reschedule mandiri paling lambat N jam sebelum main |
| `RESCHEDULE_MAX` | `1` | Maksimal reschedule mandiri per booking |
| `SEED_DEMO_BOOKINGS` | `true` | Isi booking contoh 7 hari ke depan saat database baru (+ pesanan restoran contoh hari ini) |
| `FNB_SERVICE_PCT` | `5` | Biaya layanan restoran (% dari subtotal) |
| `FNB_TAX_PCT` | `10` | Pajak restoran / PB1 (% dari subtotal + biaya layanan) |

## Halaman

| URL | Fungsi |
|---|---|
| `/` | Landing page: tentang padel, layanan, cabang, cara booking, FAQ |
| `/cabang` | Daftar cabang + tabel perbandingan fasilitas |
| `/cabang-detail?c=kemang` | Detail cabang: lapangan & harga, fasilitas, restoran & menu, pelatih, peralatan |
| `/jadwal` | Jadwal real-time per cabang (diperbarui tiap 10 detik); ketuk slot untuk menambah ke keranjang |
| `/booking` | Booking multi-slot + keranjang: beberapa jam/lapangan/cabang, pelatih & alat per booking, satu checkout |
| `/pesanan?code=OR…&t=…` | Halaman pesanan: pilih QRIS / VA (BCA, BNI, BRI, Mandiri, Permata), status lunas otomatis |
| `/tiket?code=SP…&t=…` | E-tiket dengan QR, tambah ke kalender, **reschedule mandiri**, tombol check-in untuk admin |
| `/peralatan` | Katalog sewa peralatan + cek stok per jam |
| `/pelatih` | Profil pelatih + cek ketersediaan |
| `/restoran?c=kemang` | Menu restoran per cabang, keranjang, pesan makan di tempat / bawa pulang / antar ke lapangan |
| `/cek-booking` | Cari pesanan (`OR…`), booking (`SP…`) atau pesanan restoran (`FB…`) dengan kode + no. HP |
| `/admin` | Dashboard: KPI, okupansi, daftar booking, papan dapur F&B, stok menu, **check-in e-tiket**, **log WhatsApp** |

## Aturan bisnis yang sudah diterapkan

- **Anti double booking**: lapangan & pelatih dicek tumpang-tindih jam di dalam transaksi database.
- **Harga peak**: Senin–Jumat mulai 17.00 serta Sabtu–Minggu seharian; booking lintas jam dihitung per jam.
- **Stok peralatan per jam**: stok dikurangi sesuai sewa lain yang jamnya beririsan.
- **Jadwal kerja pelatih**: hari & jam kerja dicek otomatis.
- **Hold pembayaran**: booking `pending` otomatis `expired` setelah 30 menit dan slot dilepas.
- **Pembatalan**: belum bayar → kapan saja; sudah bayar → minimal 24 jam sebelum main.
- **Privasi**: jadwal publik tidak menampilkan nama pemesan; cek booking butuh kode + no. HP.
- Status booking: `pending → paid → completed`, atau `cancelled` / `expired`.

### Keranjang, pembayaran, e-tiket & WhatsApp

- **Keranjang** disimpan di perangkat (maks. 10 booking). Jam berurutan di lapangan yang sama digabung jadi satu booking (maks. 4 jam). Sebelum checkout semua slot dicek sekaligus; slot yang bentrok ditandai merah.
- **Satu pesanan (`OR…`) = beberapa booking (`SP…`)**, dibayar sekali. Batas bayar 30 menit (`HOLD_MINUTES`).
- **Pembayaran otomatis** (Midtrans Core API): QRIS dan Virtual Account BCA/BNI/BRI/Mandiri/Permata. Lunas dideteksi lewat webhook
  `{APP_BASE_URL}/api/payments/midtrans/notify` (tanda tangan SHA-512 & nominal diverifikasi) dan cadangan cek status berkala.
  Ganti metode membatalkan tagihan lama. Bila dana masuk setelah batas waktu, pesanan dihidupkan lagi selama slot masih kosong; bila tidak, dicatat untuk refund dan pelanggan diberi tahu.
- **E-tiket** terbit per booking setelah lunas: QR berisi tautan tiket; kasir memindai lalu menekan *Check-in* (hanya di hari main).
- **WhatsApp**: pesanan dibuat (instruksi bayar), lunas (tautan e-tiket), reschedule, pembatalan, pengingat sebelum main, dan refund. Gagal kirim dicoba ulang 3×.
- **Reschedule mandiri**: booking lunas, belum check-in, ≥ 12 jam sebelum main, maks. 1×, cabang & durasi sama; pelatih/alat & pesanan F&B antar-lapangan ikut pindah.
  Jadwal baru harus berharga sama atau lebih murah (selisih tidak dikembalikan).

### Restoran (F&B)

- **Cara penyajian**: makan di restoran (no. meja opsional), bawa pulang, atau **antar ke lapangan** — wajib kode booking lapangan aktif + no. HP yang sama.
- **Waktu saji**: makan di tempat/bawa pulang hanya saat restoran buka. Antar ke lapangan disajikan pada jam mulai main (restoran harus buka di jam itu), atau segera bila sedang bermain.
- **Harga**: subtotal + biaya layanan 5% + pajak restoran 10% (dihitung ulang di server).
- **Status dapur**: `received → preparing → ready → served`, atau `cancelled`. Pembayaran terpisah: `unpaid / paid` (online simulasi atau di kasir).
- Pelanggan hanya bisa membatalkan selama status masih `received`; pesanan `received` ikut batal bila booking lapangannya batal/kedaluwarsa.
- **Menu habis**: admin mematikan menu di tab *Stok Menu*; menu tersebut tidak bisa dipesan.
- Admin: papan dapur (3 kolom, auto-refresh 30 detik), daftar pesanan, tandai lunas, KPI & menu terlaris.

## Struktur

```
server.js            entry point
src/app.js           route Express (API publik & admin)
src/services.js      logika bisnis: harga, ketersediaan, booking
src/fnb.js           logika restoran: menu, pesanan, status dapur
src/db.js            skema SQLite
src/seed.js          data contoh cabang/lapangan/menu/pelatih/peralatan
public/              frontend (HTML + CSS + JS tanpa build step)
test/api.test.js     test API (node:test)
```

> Semua data cabang, alamat, harga, dan pelatih adalah **contoh fiktif** — ganti di `src/seed.js` atau lewat database.
