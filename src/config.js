'use strict';

module.exports = {
  /** Berapa hari ke depan pelanggan boleh booking. */
  BOOKING_WINDOW_DAYS: Number(process.env.BOOKING_WINDOW_DAYS || 30),
  /** Durasi minimal & maksimal satu booking (jam). */
  MIN_DURATION: 1,
  MAX_DURATION: 4,
  /** Booking yang belum dibayar akan hangus setelah N menit dan slotnya dilepas. */
  HOLD_MINUTES: Number(process.env.HOLD_MINUTES || 30),
  /** Pembatalan booking yang sudah dibayar hanya boleh minimal N jam sebelum main. */
  CANCEL_MIN_HOURS: Number(process.env.CANCEL_MIN_HOURS || 24),
  /** Jam sibuk (peak) hari kerja dimulai jam ini. Sabtu & Minggu dihitung peak seharian. */
  PEAK_START_HOUR: 17,
  /** Mode simulasi pembayaran (untuk demo, sebelum ada payment gateway). */
  PAYMENT_SIMULATION: process.env.PAYMENT_SIMULATION !== 'false',
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'admin123',
  ADMIN_SESSION_HOURS: 12,
  PAYMENT_METHODS: ['qris', 'transfer_bca', 'transfer_mandiri', 'ewallet'],

  /** Restoran (F&B): biaya layanan & pajak restoran (PB1) dalam persen. */
  FNB_SERVICE_PCT: Number(process.env.FNB_SERVICE_PCT ?? 5),
  FNB_TAX_PCT: Number(process.env.FNB_TAX_PCT ?? 10),
  /** Batas satu pesanan F&B. */
  FNB_MAX_LINES: 30,
  FNB_MAX_QTY: 20,
};
