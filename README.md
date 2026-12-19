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
| `ADMIN_PASSWORD` | `admin123` | Password awal akun owner `admin` (dipakai saat database pertama dibuat). **Wajib diganti** di produksi |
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
| `SEED_DEMO_BOOKINGS` | `true` | Mode demo: isi & terus perbarui data contoh di semua fitur (lihat *Data contoh*). Set `false` di produksi |
| `SEED_DEMO_USERS` | ikut `SEED_DEMO_BOOKINGS` | Buat akun contoh tiap peran (lihat tabel peran). Set `false` di produksi |
| `DEMO_STAFF_PASSWORD` | `demo1234` | Password akun contoh tersebut |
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
| `/admin` | **Back office** (login per pengguna): dashboard, kalender & walk-in, booking, transaksi & refund, check-in, restoran, master lapangan & tarif, hari libur/tutup, blokir jadwal, laporan pendapatan & okupansi, laporan keuangan, pengguna & peran, log aktivitas |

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

## Back office (admin & kasir)

### Peran & hak akses

| Peran | Cakupan | Akses |
|---|---|---|
| Owner | Semua cabang | Semua fitur, termasuk kelola pengguna |
| Manajer cabang | Satu cabang | Operasional, master lapangan & tarif, kalender, blokir, refund, laporan & keuangan cabangnya |
| Kasir | Satu cabang | Dashboard, kalender, walk-in, booking (tandai lunas/selesai/batal), transaksi, check-in, restoran, stok menu, WhatsApp |
| Finance | Semua cabang | Laporan pendapatan, laporan keuangan, jurnal manual, refund, log aktivitas |

Akun pertama: `admin` / `ADMIN_PASSWORD`. Mode demo menambah `manager.kemang`, `manager.pik`, `manager.dago`, `kasir.kemang`, `kasir.pik`, `kasir.dago`, `finance` (password `DEMO_STAFF_PASSWORD`). **Nonaktifkan atau ganti password akun contoh sebelum dipakai sungguhan.** Setiap perubahan oleh staf tercatat di *Log aktivitas*.

### Fitur

- **Master lapangan & tarif**: tambah/ubah lapangan, tarif normal & peak per jam, jam buka-tutup, jam mulai peak, akhir pekan peak atau tidak, tarif pelatih, tarif & stok peralatan. Lapangan yang masih punya booking mendatang tidak bisa dinonaktifkan.
- **Kalender & walk-in**: papan harian per lapangan × jam (booking, status bayar, check-in, blokir) dan tampilan bulanan (jumlah booking, okupansi, libur). Ketuk slot kosong → walk-in: nama wajib, no. HP opsional, bayar tunai/EDC/QRIS kasir/transfer atau tagih nanti. Walk-in boleh untuk jam yang sedang berjalan.
- **Hari libur & tutup**: hari libur = tarif peak seharian; hari tutup = semua slot "Tutup", booking ditolak. Bisa untuk semua cabang atau satu cabang; booking yang terdampak ditampilkan.
- **Blokir jadwal / maintenance**: per lapangan atau seluruh cabang, jenis maintenance/event/sewa privat, bisa berulang mingguan. Ditolak bila bentrok booking aktif. Tampil di jadwal publik sebagai "Maint.".
- **Transaksi & status**: semua pesanan booking (online & walk-in), booking lama, dan pesanan restoran dengan filter periode/jenis/status/sumber. Detail berisi pembayaran, refund, riwayat; aksi terima bayar di kasir, batalkan, dan **catat refund** (daftar "Perlu refund" otomatis: pesanan lunas yang dibatalkan dan pembayaran yang masuk setelah pesanan hangus).
- **Laporan pendapatan & okupansi**: per cabang dan total, pendapatan lapangan/pelatih/alat/F&B, refund, bersih, okupansi (kapasitas = lapangan aktif × jam buka − hari tutup − jam diblokir), grafik harian, okupansi per jam, per lapangan, sumber online vs walk-in, metode bayar, ekspor CSV.

### Laporan keuangan (per cabang & konsolidasi)

- Buku besar per cabang dengan bagan akun (kas, bank & payment gateway, persediaan, aset tetap, hutang PB1, titipan pelanggan, modal, pendapatan per layanan, refund, HPP, beban operasional).
- **Jurnal otomatis basis kas** dari transaksi lunas: booking (Dr kas/bank, Cr pendapatan lapangan/pelatih/alat), restoran (Cr pendapatan F&B, service charge, hutang PB1), pembayaran yang masuk setelah pesanan hangus (Cr titipan pelanggan), refund. Pembayaran tunai/kasir masuk *Kas Tunai*, lainnya *Bank & Payment Gateway*.
- **Jurnal manual** untuk gaji, listrik, sewa, pembelian aset, HPP/stock opname, setoran modal.
- Laporan: **Laba rugi**, **Neraca** (dengan cek seimbang), **Arus kas** (metode langsung, dicocokkan dengan saldo kas), **Neraca saldo**, **Jurnal umum**; kolom per cabang + **Konsolidasi**. Tidak ada transaksi antar-cabang sehingga konsolidasi = penjumlahan cabang (tanpa eliminasi). Ekspor CSV & cetak.
- Mode demo mengisi saldo awal tahun, ringkasan penjualan bulan-bulan sebelum data transaksi contoh, beban bulanan, HPP F&B, setoran PB1, dan bagi hasil pelatih (ditandai "data contoh"; bisa dihapus dari menu Jurnal umum).

### Data contoh (mode demo)

Saat `SEED_DEMO_BOOKINGS` aktif, `src/demo.js` mengisi semua fitur dengan data yang saling cocok, mulai awal bulan lalu sampai 14 hari ke depan, lalu memperbaruinya tiap 10 menit supaya hari ini terus "berjalan":

- Booking online (keranjang multi-slot, QRIS & VA, pelatih, sewa alat, reschedule), pesanan menunggu bayar, hangus, dibatalkan, dan dibatalkan setelah lunas (sebagian sudah direfund, sebagian masih "perlu refund").
- Walk-in kasir (tunai/EDC/QRIS/transfer), check-in e-tiket, booking selesai, beberapa tidak datang.
- Pesanan restoran per jam (makan di tempat, antar ke lapangan, bawa pulang) dengan status dapur & pembayaran mengikuti waktu.
- Maintenance rutin tiap Selasa pagi, turnamen Sabtu malam kedua tiap bulan, satu hari tutup, hari libur Natal & Tahun Baru.
- Kotak keluar WhatsApp & log aktivitas staf untuk 3 hari terakhir.

Nomor HP pelanggan contoh memakai awalan `0800` (bukan nomor seluler), jadi tidak ada WhatsApp yang terkirim ke orang sungguhan. **Matikan mode demo (`SEED_DEMO_BOOKINGS=false`, `SEED_DEMO_USERS=false`) dan mulai dengan database kosong sebelum dipakai untuk operasional sungguhan.**

## Struktur

```
server.js            entry point
src/app.js           route Express (API publik & admin)
src/services.js      logika bisnis: harga, ketersediaan, booking
src/fnb.js           logika restoran: menu, pesanan, status dapur
src/backoffice.js    back office: peran, master, kalender, blokir, walk-in, transaksi, laporan
src/accounting.js    buku besar, jurnal otomatis, laba rugi, neraca, arus kas
src/demo.js          data contoh mode demo (booking, walk-in, restoran, refund, jurnal)
src/db.js            skema SQLite
src/seed.js          data contoh cabang/lapangan/menu/pelatih/peralatan
public/              frontend (HTML + CSS + JS tanpa build step)
test/*.test.js       test API (node:test)
```

> Semua data cabang, alamat, harga, dan pelatih adalah **contoh fiktif** — ganti di `src/seed.js` atau lewat database.
