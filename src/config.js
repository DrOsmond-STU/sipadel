'use strict';

const env = process.env;
const PAYMENT_PROVIDER = String(env.PAYMENT_PROVIDER || 'simulation').toLowerCase();

module.exports = {
  /** Alamat publik aplikasi, dipakai untuk tautan e-tiket & pembayaran di pesan WhatsApp. */
  APP_BASE_URL: String(env.APP_BASE_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/+$/, ''),

  /** Berapa hari ke depan pelanggan boleh booking. */
  BOOKING_WINDOW_DAYS: Number(env.BOOKING_WINDOW_DAYS || 30),
  /** Durasi minimal & maksimal satu booking (jam). */
  MIN_DURATION: 1,
  MAX_DURATION: 4,
  /** Batas isi keranjang dalam satu pesanan. */
  CART_MAX_ITEMS: 10,
  /** Booking yang belum dibayar akan hangus setelah N menit dan slotnya dilepas. */
  HOLD_MINUTES: Number(env.HOLD_MINUTES || 30),
  /** Pembatalan booking yang sudah dibayar hanya boleh minimal N jam sebelum main. */
  CANCEL_MIN_HOURS: Number(env.CANCEL_MIN_HOURS || 24),
  /** Reschedule mandiri: paling lambat N jam sebelum main, maksimal M kali per booking. */
  RESCHEDULE_MIN_HOURS: Number(env.RESCHEDULE_MIN_HOURS || 12),
  RESCHEDULE_MAX: Number(env.RESCHEDULE_MAX || 1),
  /** Jam sibuk (peak) hari kerja dimulai jam ini. Sabtu & Minggu dihitung peak seharian. */
  PEAK_START_HOUR: 17,

  /**
   * Payment gateway: 'simulation' (demo, tanpa uang sungguhan) atau 'midtrans'.
   * Midtrans butuh MIDTRANS_SERVER_KEY; URL notifikasi: {APP_BASE_URL}/api/payments/midtrans/notify
   */
  PAYMENT_PROVIDER,
  MIDTRANS_SERVER_KEY: env.MIDTRANS_SERVER_KEY || '',
  MIDTRANS_IS_PRODUCTION: env.MIDTRANS_IS_PRODUCTION === 'true',
  /** Mode simulasi pembayaran aktif bila tidak memakai payment gateway sungguhan. */
  PAYMENT_SIMULATION: PAYMENT_PROVIDER === 'simulation',
  /** QRIS bisa dibayar dari semua e-wallet & m-banking; VA per bank. */
  PAYMENT_METHODS: ['qris', 'va_bca', 'va_bni', 'va_bri', 'va_mandiri', 'va_permata'],

  /**
   * Notifikasi WhatsApp: 'log' (hanya dicatat di dashboard admin) atau 'fonnte' (butuh FONNTE_TOKEN).
   * Pengingat dikirim N jam sebelum jadwal main.
   */
  WA_PROVIDER: String(env.WA_PROVIDER || 'log').toLowerCase(),
  FONNTE_TOKEN: env.FONNTE_TOKEN || '',
  WA_REMINDER_HOURS: Number(env.WA_REMINDER_HOURS || 3),

  ADMIN_PASSWORD: env.ADMIN_PASSWORD || 'admin123',
  ADMIN_SESSION_HOURS: 12,
  /** Password akun contoh back office (manager/kasir/finance) yang dibuat saat mode demo aktif. */
  DEMO_STAFF_PASSWORD: env.DEMO_STAFF_PASSWORD || 'demo1234',
  /** Buat akun contoh per peran (mode demo). Set 'false' di produksi. */
  SEED_DEMO_USERS: env.SEED_DEMO_USERS ? env.SEED_DEMO_USERS !== 'false' : env.SEED_DEMO_BOOKINGS !== 'false',

  /** Restoran (F&B): biaya layanan & pajak restoran (PB1) dalam persen. */
  FNB_SERVICE_PCT: Number(env.FNB_SERVICE_PCT ?? 5),
  FNB_TAX_PCT: Number(env.FNB_TAX_PCT ?? 10),
  /** Batas satu pesanan F&B. */
  FNB_MAX_LINES: 30,
  FNB_MAX_QTY: 20,
};
