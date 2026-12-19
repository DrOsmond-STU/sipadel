'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  address TEXT NOT NULL,
  phone TEXT,
  whatsapp TEXT,
  open_hour INTEGER NOT NULL DEFAULT 6,
  close_hour INTEGER NOT NULL DEFAULT 23,
  description TEXT,
  color TEXT DEFAULT '#0f766e',
  maps_url TEXT
);

CREATE TABLE IF NOT EXISTS courts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('indoor','outdoor')),
  surface TEXT NOT NULL,
  description TEXT,
  price_per_hour INTEGER NOT NULL,
  peak_price_per_hour INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS facilities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  icon TEXT,
  description TEXT
);

CREATE TABLE IF NOT EXISTS restaurants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL UNIQUE REFERENCES branches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  open_hour INTEGER NOT NULL,
  close_hour INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS menu_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  price INTEGER NOT NULL,
  description TEXT,
  is_recommended INTEGER NOT NULL DEFAULT 0,
  is_available INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS equipment (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  price_per_session INTEGER NOT NULL,
  stock INTEGER NOT NULL,
  description TEXT,
  icon TEXT
);

CREATE TABLE IF NOT EXISTS coaches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  level TEXT NOT NULL,
  specialty TEXT,
  bio TEXT,
  experience_years INTEGER NOT NULL DEFAULT 1,
  rating REAL NOT NULL DEFAULT 5,
  price_per_hour INTEGER NOT NULL,
  work_days TEXT NOT NULL DEFAULT '1,2,3,4,5,6,0',
  work_start INTEGER NOT NULL DEFAULT 7,
  work_end INTEGER NOT NULL DEFAULT 21,
  languages TEXT DEFAULT 'Indonesia',
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  court_id INTEGER REFERENCES courts(id),
  coach_id INTEGER REFERENCES coaches(id),
  date TEXT NOT NULL,
  start_hour INTEGER NOT NULL,
  end_hour INTEGER NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  customer_email TEXT,
  players INTEGER NOT NULL DEFAULT 4,
  notes TEXT,
  related_code TEXT,
  court_amount INTEGER NOT NULL DEFAULT 0,
  coach_amount INTEGER NOT NULL DEFAULT 0,
  equipment_amount INTEGER NOT NULL DEFAULT 0,
  total_amount INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','paid','completed','cancelled','expired')),
  payment_method TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT,
  cancelled_at TEXT,
  order_id INTEGER REFERENCES orders(id),
  ticket_token TEXT,
  reschedule_count INTEGER NOT NULL DEFAULT 0,
  rescheduled_at TEXT,
  checked_in_at TEXT,
  reminder_sent_at TEXT
);

-- Satu checkout keranjang = satu pesanan (order) berisi satu atau lebih booking, dibayar sekaligus.
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  access_token TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  customer_email TEXT,
  total_amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','cancelled','expired')),
  payment_method TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT,
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);

-- Tagihan ke payment gateway (QRIS / Virtual Account). Satu pesanan bisa punya beberapa
-- percobaan (mis. ganti metode); hanya satu yang berstatus 'paid'.
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_type TEXT NOT NULL CHECK (ref_type IN ('order','fnb')),
  ref_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  method TEXT NOT NULL,
  external_id TEXT NOT NULL UNIQUE,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','expired','cancelled','failed')),
  qr_string TEXT,
  va_number TEXT,
  bank TEXT,
  biller_code TEXT,
  provider_ref TEXT,
  expires_at TEXT NOT NULL,
  raw TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT,
  checked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_payments_ref ON payments(ref_type, ref_id);

-- Kotak keluar notifikasi WhatsApp.
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL DEFAULT 'whatsapp',
  event TEXT NOT NULL,
  ref_code TEXT,
  to_phone TEXT NOT NULL,
  body TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','logged')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_status ON notifications(status, id);

-- Riwayat perubahan booking (reschedule, check-in, pembayaran terlambat, dll).
CREATE TABLE IF NOT EXISTS booking_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bookings_slot ON bookings(branch_id, date, status);
CREATE INDEX IF NOT EXISTS idx_bookings_court ON bookings(court_id, date);
CREATE INDEX IF NOT EXISTS idx_bookings_coach ON bookings(coach_id, date);

CREATE TABLE IF NOT EXISTS booking_equipment (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  equipment_id INTEGER NOT NULL REFERENCES equipment(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price INTEGER NOT NULL,
  subtotal INTEGER NOT NULL
);

-- Pesanan restoran (F&B): makan di tempat, antar ke lapangan, atau bawa pulang.
CREATE TABLE IF NOT EXISTS fnb_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
  booking_id INTEGER REFERENCES bookings(id),
  court_id INTEGER REFERENCES courts(id),
  service_type TEXT NOT NULL CHECK (service_type IN ('dine_in','court','takeaway')),
  table_no TEXT,
  order_date TEXT NOT NULL,
  serve_hour INTEGER,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  notes TEXT,
  subtotal INTEGER NOT NULL,
  service_charge INTEGER NOT NULL DEFAULT 0,
  tax INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received','preparing','ready','served','cancelled')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid')),
  payment_method TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  cancelled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_fnb_branch_day ON fnb_orders(branch_id, order_date, status);
CREATE INDEX IF NOT EXISTS idx_fnb_booking ON fnb_orders(booking_id);

-- ===================================================================== back office
-- Pengguna back office & peran: owner, manager (manajer cabang), kasir, finance.
-- branch_id NULL = semua cabang; selain itu akses dibatasi ke cabang tersebut.
CREATE TABLE IF NOT EXISTS staff_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','manager','kasir','finance')),
  branch_id INTEGER REFERENCES branches(id),
  password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);

-- Jejak aktivitas staf (perubahan status, refund, master data, blokir jadwal, jurnal).
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES staff_users(id),
  username TEXT,
  branch_id INTEGER,
  action TEXT NOT NULL,
  entity TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_log(id DESC);

-- Kalender operasional: hari libur (tarif peak seharian) atau cabang tutup. branch_id NULL = semua cabang.
CREATE TABLE IF NOT EXISTS calendar_days (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('holiday','closed')),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_calendar_date ON calendar_days(date);

-- Blokir jadwal lapangan (maintenance, event, dll). court_id NULL = semua lapangan di cabang.
CREATE TABLE IF NOT EXISTS court_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  court_id INTEGER REFERENCES courts(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  start_hour INTEGER NOT NULL,
  end_hour INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'maintenance' CHECK (kind IN ('maintenance','event','private','other')),
  reason TEXT,
  created_by INTEGER REFERENCES staff_users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_blocks_day ON court_blocks(branch_id, date);

-- Pengembalian dana ke pelanggan.
CREATE TABLE IF NOT EXISTS refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_type TEXT NOT NULL CHECK (ref_type IN ('booking','order','fnb')),
  ref_id INTEGER NOT NULL,
  ref_code TEXT NOT NULL,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL,
  note TEXT,
  created_by INTEGER REFERENCES staff_users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_refunds_ref ON refunds(ref_type, ref_id);

-- Akuntansi: bagan akun, jurnal (otomatis dari transaksi + manual), baris jurnal.
CREATE TABLE IF NOT EXISTS accounts (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset','contra_asset','liability','equity','revenue','contra_revenue','cogs','expense')),
  subtype TEXT,
  is_cash INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  date TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id INTEGER,
  ref TEXT,
  memo TEXT,
  created_by INTEGER REFERENCES staff_users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_journal_source ON journal_entries(source_type, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journal_date ON journal_entries(branch_id, date);

CREATE TABLE IF NOT EXISTS journal_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_code TEXT NOT NULL REFERENCES accounts(code),
  debit INTEGER NOT NULL DEFAULT 0,
  credit INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON journal_lines(entry_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS fnb_order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES fnb_orders(id) ON DELETE CASCADE,
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id),
  name TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price INTEGER NOT NULL,
  subtotal INTEGER NOT NULL
);
`;

/** Perubahan skema untuk basis data yang dibuat versi sebelumnya. */
function migrate(db) {
  const cols = db.prepare('PRAGMA table_info(menu_items)').all().map((c) => c.name);
  if (!cols.includes('is_available')) {
    db.exec('ALTER TABLE menu_items ADD COLUMN is_available INTEGER NOT NULL DEFAULT 1');
  }
  const bcols = db.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name);
  const add = {
    order_id: 'INTEGER REFERENCES orders(id)',
    ticket_token: 'TEXT',
    reschedule_count: 'INTEGER NOT NULL DEFAULT 0',
    rescheduled_at: 'TEXT',
    checked_in_at: 'TEXT',
    reminder_sent_at: 'TEXT',
  };
  for (const [col, def] of Object.entries(add)) {
    if (!bcols.includes(col)) db.exec(`ALTER TABLE bookings ADD COLUMN ${col} ${def}`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_bookings_order ON bookings(order_id)');
  const addCols = (table, defs) => {
    const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    for (const [col, def] of Object.entries(defs)) if (!have.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  addCols('orders', { source: "TEXT NOT NULL DEFAULT 'online'", created_by: 'INTEGER' });
  addCols('branches', { peak_start_hour: 'INTEGER NOT NULL DEFAULT 17', weekend_peak: 'INTEGER NOT NULL DEFAULT 1' });
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_ticket ON bookings(ticket_token)');
}

function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Run fn inside an IMMEDIATE transaction (write lock taken up front). */
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { openDatabase, transaction };
