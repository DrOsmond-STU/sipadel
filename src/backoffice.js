'use strict';
/**
 * Back office SiPadel: pengguna & hak akses peran, master lapangan & tarif, kalender operasional,
 * blokir jadwal, walk-in booking di kasir, manajemen transaksi & refund, laporan pendapatan/okupansi,
 * dan laporan keuangan (via modul akuntansi).
 */
const crypto = require('node:crypto');
const config = require('./config');
const { transaction } = require('./db');
const { AppError } = require('./errors');
const { nowParts, isValidDate, addDays, diffDays } = require('./time');
const { createAccounting } = require('./accounting');

// ------------------------------------------------------------------- peran
const PERMISSIONS = {
  dashboard: 'Dashboard & KPI',
  'calendar.view': 'Lihat kalender jadwal',
  walkin: 'Walk-in booking di kasir',
  checkin: 'Check-in e-tiket',
  'bookings.view': 'Lihat booking',
  'bookings.edit': 'Ubah status booking (lunas/selesai/batal)',
  'transactions.view': 'Lihat transaksi',
  'transactions.refund': 'Catat refund',
  fnb: 'Papan dapur & pesanan restoran',
  menu: 'Stok menu restoran',
  master: 'Master lapangan & tarif',
  'calendar.edit': 'Master kalender (libur/tutup)',
  blocks: 'Blokir jadwal / maintenance',
  reports: 'Laporan pendapatan & okupansi',
  'finance.view': 'Laporan keuangan (laba rugi, neraca, arus kas)',
  'finance.journal': 'Input jurnal manual',
  wa: 'Log WhatsApp',
  users: 'Kelola pengguna & peran',
  audit: 'Log aktivitas',
};

const ROLES = {
  owner: { label: 'Owner', desc: 'Akses penuh ke semua cabang dan pengaturan.', perms: Object.keys(PERMISSIONS) },
  manager: {
    label: 'Manajer cabang',
    desc: 'Operasional, master data, laporan & keuangan cabangnya.',
    perms: Object.keys(PERMISSIONS).filter((p) => p !== 'users'),
  },
  kasir: {
    label: 'Kasir',
    desc: 'Walk-in, check-in, pembayaran di kasir, restoran.',
    perms: ['dashboard', 'calendar.view', 'walkin', 'checkin', 'bookings.view', 'bookings.edit', 'transactions.view', 'fnb', 'menu', 'wa'],
  },
  finance: {
    label: 'Finance / akuntan',
    desc: 'Laporan, refund, dan jurnal keuangan semua cabang.',
    perms: ['dashboard', 'calendar.view', 'bookings.view', 'transactions.view', 'transactions.refund', 'reports', 'finance.view', 'finance.journal', 'audit'],
  },
};

const WALKIN_METHODS = { cash: 'Tunai', edc: 'Kartu debit/kredit (EDC)', qris: 'QRIS kasir', transfer: 'Transfer bank' };
const REFUND_METHODS = { cash: 'Tunai', transfer: 'Transfer bank' };
const BLOCK_KINDS = { maintenance: 'Maintenance', event: 'Event / turnamen', private: 'Sewa privat', other: 'Lainnya' };

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 32);
  const want = Buffer.from(hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const int = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));
const pad = (n) => String(n).padStart(2, '0');

function createBackOffice(db, svc) {
  const I = svc._internal;
  const acc = createAccounting(db);

  // -------------------------------------------------------------- pengguna
  function ensureOwner() {
    if (db.prepare('SELECT COUNT(*) n FROM staff_users').get().n) return;
    db.prepare(`INSERT INTO staff_users (username, name, role, branch_id, password_hash)
      VALUES ('admin', 'Owner', 'owner', NULL, ?)`).run(hashPassword(config.ADMIN_PASSWORD));
  }

  /** Akun contoh tiap peran (mode demo). Password sama: lihat README. */
  function seedDemoUsers() {
    if (db.prepare("SELECT 1 FROM settings WHERE key = 'demo_users_v2'").get()) return false;
    const br = (slug) => (db.prepare('SELECT id FROM branches WHERE slug = ?').get(slug) || {}).id || null;
    const pw = hashPassword(config.DEMO_STAFF_PASSWORD);
    const ins = db.prepare(`INSERT OR IGNORE INTO staff_users (username, name, role, branch_id, password_hash) VALUES (?,?,?,?,?)`);
    ins.run('manager.kemang', 'Maya (Manajer Kemang)', 'manager', br('kemang'), pw);
    ins.run('manager.pik', 'Dimas (Manajer PIK)', 'manager', br('pik'), pw);
    ins.run('manager.dago', 'Laras (Manajer Dago)', 'manager', br('dago'), pw);
    ins.run('kasir.kemang', 'Rudi (Kasir Kemang)', 'kasir', br('kemang'), pw);
    ins.run('kasir.pik', 'Sinta (Kasir PIK)', 'kasir', br('pik'), pw);
    ins.run('kasir.dago', 'Asep (Kasir Dago)', 'kasir', br('dago'), pw);
    ins.run('finance', 'Fajar (Finance)', 'finance', null, pw);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('demo_users_v2', datetime('now'))").run();
    return true;
  }

  /** Contoh kalender operasional: libur Natal & Tahun Baru, dan satu jadwal maintenance. */
  function seedDemoCalendar(today) {
    if (db.prepare("SELECT 1 FROM settings WHERE key = 'demo_calendar'").get()) return false;
    const y = Number(today.slice(0, 4));
    const ins = db.prepare('INSERT INTO calendar_days (branch_id, date, kind, note) VALUES (NULL, ?, ?, ?)');
    for (const [d, note] of [[`${y}-12-25`, 'Hari Raya Natal'], [`${y + 1}-01-01`, `Tahun Baru ${y + 1}`]]) {
      if (d >= today) ins.run(d, 'holiday', note);
    }
    const dago = db.prepare("SELECT id FROM branches WHERE slug = 'dago'").get();
    const court = dago && db.prepare('SELECT id FROM courts WHERE branch_id = ? ORDER BY id DESC LIMIT 1').get(dago.id);
    if (court) {
      // Cari pagi kosong 3–9 hari ke depan untuk contoh maintenance.
      for (let i = 3; i < 10; i++) {
        const d = addDays(today, i);
        const busy = db.prepare(`SELECT 1 FROM bookings WHERE court_id = ? AND date = ? AND status IN ('pending','paid')
          AND start_hour < 9 AND end_hour > 6`).get(court.id, d);
        if (!busy) {
          db.prepare(`INSERT INTO court_blocks (branch_id, court_id, date, start_hour, end_hour, kind, reason)
            VALUES (?,?,?,6,9,'maintenance','Penggantian rumput sintetis (contoh)')`).run(dago.id, court.id, d);
          break;
        }
      }
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('demo_calendar', ?)").run(today);
    return true;
  }

  const sessions = new Map();
  const attempts = new Map();

  function publicUser(u) {
    if (!u) return null;
    const branch = u.branch_id ? db.prepare('SELECT id, slug, name FROM branches WHERE id = ?').get(u.branch_id) : null;
    return {
      id: u.id, username: u.username, name: u.name, role: u.role, role_label: ROLES[u.role].label,
      branch, branch_id: u.branch_id, is_active: !!u.is_active, last_login_at: u.last_login_at, created_at: u.created_at,
      perms: ROLES[u.role].perms,
    };
  }

  function login(username, password, ip = 'x') {
    const key = `${ip}|${String(username || 'admin').toLowerCase()}`;
    const att = attempts.get(key) || { n: 0, until: 0 };
    if (att.until > Date.now()) throw new AppError(429, 'Terlalu banyak percobaan login. Coba lagi beberapa menit lagi.');
    const u = db.prepare('SELECT * FROM staff_users WHERE username = ?').get(String(username || 'admin').trim());
    if (!u || !u.is_active || !verifyPassword(password, u.password_hash)) {
      att.n += 1;
      if (att.n >= 5) { att.n = 0; att.until = Date.now() + 5 * 60 * 1000; }
      attempts.set(key, att);
      throw new AppError(401, u && !u.is_active ? 'Akun dinonaktifkan' : 'Username atau password salah');
    }
    attempts.delete(key);
    const token = crypto.randomBytes(24).toString('hex');
    sessions.set(token, { userId: u.id, exp: Date.now() + config.ADMIN_SESSION_HOURS * 3600 * 1000 });
    db.prepare("UPDATE staff_users SET last_login_at = datetime('now') WHERE id = ?").run(u.id);
    audit(u, 'login', null, null);
    return { token, user: publicUser(u) };
  }

  function authenticate(token) {
    const s = sessions.get(token);
    if (!s || s.exp < Date.now()) { sessions.delete(token); return null; }
    const u = db.prepare('SELECT * FROM staff_users WHERE id = ? AND is_active = 1').get(s.userId);
    if (!u) { sessions.delete(token); return null; }
    return publicUser(u);
  }
  function logout(token) { sessions.delete(token); }

  const can = (user, perm) => !!user && ROLES[user.role].perms.includes(perm);

  /** Cabang yang boleh dilihat: user cabang → hanya cabangnya; user pusat → filter opsional. */
  function scopeIds(user, slug) {
    if (user.branch_id) {
      if (slug && slug !== user.branch.slug) throw new AppError(403, `Akun Anda hanya untuk ${user.branch.name}`);
      return [user.branch_id];
    }
    if (slug) return [I.getBranch(slug).id];
    return db.prepare('SELECT id FROM branches ORDER BY id').all().map((r) => r.id);
  }
  function scopeSlug(user, slug) {
    if (user.branch_id) {
      if (slug && slug !== user.branch.slug) throw new AppError(403, `Akun Anda hanya untuk ${user.branch.name}`);
      return user.branch.slug;
    }
    return slug || '';
  }
  function assertBranch(user, branchId) {
    if (user.branch_id && Number(branchId) !== user.branch_id) {
      throw new AppError(403, `Akun Anda hanya untuk ${user.branch.name}`);
    }
  }

  function audit(user, action, entity, detail, branchId = null) {
    db.prepare('INSERT INTO audit_log (user_id, username, branch_id, action, entity, detail) VALUES (?,?,?,?,?,?)')
      .run(user ? user.id : null, user ? user.username : null, branchId ?? (user ? user.branch_id : null), action, entity || null,
        detail == null ? null : String(detail).slice(0, 500));
  }

  function listAudit(user, { limit = 200 } = {}) {
    const ids = scopeIds(user);
    const lim = Math.min(Number(limit) || 200, 500);
    return db.prepare(`SELECT a.*, br.name AS branch_name FROM audit_log a LEFT JOIN branches br ON br.id = a.branch_id
      ${user.branch_id ? `WHERE a.branch_id IN (${ids.join(',')})` : ''} ORDER BY a.id DESC LIMIT ${lim}`).all();
  }

  function listUsers() {
    return db.prepare('SELECT * FROM staff_users ORDER BY role, username').all().map(publicUser);
  }

  function validateUserInput(input, creating) {
    const errors = [];
    const out = {};
    if (creating) {
      out.username = String(input.username || '').trim().toLowerCase();
      if (!/^[a-z0-9._-]{3,30}$/.test(out.username)) errors.push('Username 3–30 karakter: huruf kecil, angka, titik, minus');
    }
    if (creating || input.name !== undefined) {
      out.name = String(input.name || '').trim();
      if (out.name.length < 2 || out.name.length > 60) errors.push('Nama 2–60 karakter');
    }
    if (creating || input.role !== undefined) {
      out.role = String(input.role || '');
      if (!ROLES[out.role]) errors.push('Peran tidak dikenal');
    }
    if (creating || input.branch !== undefined) {
      out.branch_id = input.branch ? I.getBranch(input.branch).id : null;
      if ((out.role === 'manager' || out.role === 'kasir') && !out.branch_id) errors.push('Manajer & kasir wajib memilih cabang');
    }
    if (creating || input.password) {
      out.password = String(input.password || '');
      if (out.password.length < 8) errors.push('Password minimal 8 karakter');
    }
    if (input.is_active !== undefined) out.is_active = input.is_active ? 1 : 0;
    if (errors.length) throw new AppError(400, 'Data pengguna tidak valid', errors);
    return out;
  }

  function createUser(actor, input) {
    const v = validateUserInput(input, true);
    if (db.prepare('SELECT 1 FROM staff_users WHERE username = ?').get(v.username)) throw new AppError(409, 'Username sudah dipakai');
    const id = Number(db.prepare(`INSERT INTO staff_users (username, name, role, branch_id, password_hash) VALUES (?,?,?,?,?)`)
      .run(v.username, v.name, v.role, v.branch_id, hashPassword(v.password)).lastInsertRowid);
    audit(actor, 'user.create', v.username, `${ROLES[v.role].label}`);
    return publicUser(db.prepare('SELECT * FROM staff_users WHERE id = ?').get(id));
  }

  function updateUser(actor, id, input) {
    const u = db.prepare('SELECT * FROM staff_users WHERE id = ?').get(Number(id));
    if (!u) throw new AppError(404, 'Pengguna tidak ditemukan');
    const v = validateUserInput({ ...input, role: input.role ?? u.role, branch: input.branch !== undefined ? input.branch : undefined }, false);
    const role = v.role || u.role;
    const branchId = v.branch_id !== undefined ? v.branch_id : u.branch_id;
    if ((role === 'manager' || role === 'kasir') && !branchId) throw new AppError(400, 'Manajer & kasir wajib memilih cabang');
    const active = v.is_active !== undefined ? v.is_active : u.is_active;
    if (u.role === 'owner' && (role !== 'owner' || !active)) {
      const owners = db.prepare("SELECT COUNT(*) n FROM staff_users WHERE role = 'owner' AND is_active = 1").get().n;
      if (owners <= 1) throw new AppError(409, 'Harus ada minimal satu owner aktif');
    }
    if (u.id === actor.id && !active) throw new AppError(409, 'Tidak bisa menonaktifkan akun sendiri');
    db.prepare('UPDATE staff_users SET name = ?, role = ?, branch_id = ?, is_active = ? WHERE id = ?')
      .run(v.name || u.name, role, role === 'owner' || role === 'finance' ? (branchId || null) : branchId, active, u.id);
    if (v.password) db.prepare('UPDATE staff_users SET password_hash = ? WHERE id = ?').run(hashPassword(v.password), u.id);
    if (!active || v.password) for (const [t, s] of sessions) if (s.userId === u.id && t) sessions.delete(t);
    audit(actor, 'user.update', u.username, JSON.stringify({ role, branch_id: branchId, active: !!active, password: !!v.password }));
    return publicUser(db.prepare('SELECT * FROM staff_users WHERE id = ?').get(u.id));
  }

  function changeOwnPassword(user, oldPw, newPw) {
    const u = db.prepare('SELECT * FROM staff_users WHERE id = ?').get(user.id);
    if (!verifyPassword(oldPw, u.password_hash)) throw new AppError(400, 'Password lama salah');
    if (String(newPw || '').length < 8) throw new AppError(400, 'Password baru minimal 8 karakter');
    db.prepare('UPDATE staff_users SET password_hash = ? WHERE id = ?').run(hashPassword(newPw), u.id);
    audit(user, 'user.password', u.username, null);
    return { ok: true };
  }

  // ------------------------------------------------------- dashboard (scoped)
  function summary(user, date) {
    const s = I.adminSummary(date);
    if (!user.branch_id) return s;
    const rows = s.branches.filter((b) => b.id === user.branch_id);
    const month = s.date.slice(0, 7);
    const monthRevenue = db.prepare(`SELECT COALESCE(SUM(total_amount),0) v FROM bookings
      WHERE branch_id = ? AND substr(date,1,7) = ? AND status IN ('paid','completed')`).get(user.branch_id, month).v;
    const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
    return {
      ...s,
      branches: rows,
      fnb: { ...s.fnb, orders: sum('fnb_orders'), active: sum('fnb_active'), revenue: sum('fnb_revenue'), unpaid: sum('fnb_unpaid') },
      totals: { bookings: sum('bookings'), revenue: sum('revenue'), pending: sum('pending'), month_revenue: monthRevenue },
      next7: db.prepare(`SELECT date, COUNT(*) AS n FROM bookings WHERE branch_id = ? AND date >= ? AND date < ?
        AND status IN ('pending','paid','completed') GROUP BY date ORDER BY date`).all(user.branch_id, s.date, addDays(s.date, 7)),
    };
  }

  // ------------------------------------------------------ master lapangan
  function masterCourts(user, slug) {
    const sl = scopeSlug(user, slug) || db.prepare('SELECT slug FROM branches ORDER BY id LIMIT 1').get().slug;
    const b = I.getBranch(sl);
    const today = nowParts().date;
    const courts = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM bookings bk WHERE bk.court_id = c.id AND bk.date >= ?
        AND bk.status IN ('pending','paid')) AS upcoming FROM courts c WHERE c.branch_id = ? ORDER BY c.id`).all(today, b.id);
    return {
      branch: {
        id: b.id, slug: b.slug, name: b.name, open_hour: b.open_hour, close_hour: b.close_hour,
        peak_start_hour: b.peak_start_hour ?? config.PEAK_START_HOUR, weekend_peak: b.weekend_peak !== 0,
      },
      courts,
      coaches: db.prepare('SELECT id, name, level, price_per_hour, is_active FROM coaches WHERE branch_id = ? ORDER BY id').all(b.id),
      equipment: db.prepare('SELECT id, name, category, price_per_session, stock, icon FROM equipment WHERE branch_id = ? ORDER BY id').all(b.id),
    };
  }

  function validPrice(v, label, errors, { min = 0, max = 50000000 } = {}) {
    const n = int(v);
    if (!Number.isInteger(n) || n < min || n > max) errors.push(`${label} harus angka bulat ${min.toLocaleString('id-ID')}–${max.toLocaleString('id-ID')}`);
    return n;
  }

  function saveBranchTariff(user, slug, input) {
    const b = I.getBranch(slug);
    assertBranch(user, b.id);
    const errors = [];
    const open = int(input.open_hour ?? b.open_hour);
    const close = int(input.close_hour ?? b.close_hour);
    const peak = int(input.peak_start_hour ?? b.peak_start_hour);
    if (!Number.isInteger(open) || open < 0 || open > 23) errors.push('Jam buka 0–23');
    if (!Number.isInteger(close) || close < 1 || close > 24 || close <= open) errors.push('Jam tutup harus setelah jam buka (maks. 24)');
    if (!Number.isInteger(peak) || peak < 0 || peak > 24) errors.push('Jam mulai peak 0–24');
    if (errors.length) throw new AppError(400, 'Pengaturan tidak valid', errors);
    const outside = db.prepare(`SELECT COUNT(*) n FROM bookings WHERE branch_id = ? AND date >= ? AND status IN ('pending','paid')
      AND (start_hour < ? OR end_hour > ?)`).get(b.id, nowParts().date, open, close).n;
    if (outside) throw new AppError(409, `Ada ${outside} booking mendatang di luar jam operasional baru. Pindahkan dulu sebelum mengubah jam.`);
    const weekend = input.weekend_peak === undefined ? (b.weekend_peak !== 0 ? 1 : 0) : (input.weekend_peak ? 1 : 0);
    db.prepare('UPDATE branches SET open_hour = ?, close_hour = ?, peak_start_hour = ?, weekend_peak = ? WHERE id = ?')
      .run(open, close, peak, weekend, b.id);
    audit(user, 'branch.tariff', b.name, `buka ${open}–${close}, peak mulai ${peak}, akhir pekan ${weekend ? 'peak' : 'normal'}`, b.id);
    return masterCourts(user, b.slug);
  }

  function courtFields(input, errors, current = {}) {
    const name = String(input.name ?? current.name ?? '').trim();
    if (name.length < 2 || name.length > 60) errors.push('Nama lapangan 2–60 karakter');
    const type = String(input.type ?? current.type ?? 'indoor');
    if (!['indoor', 'outdoor'].includes(type)) errors.push('Tipe harus indoor/outdoor');
    const surface = String(input.surface ?? current.surface ?? 'Artificial grass').trim().slice(0, 60) || 'Artificial grass';
    const price = validPrice(input.price_per_hour ?? current.price_per_hour, 'Tarif normal', errors, { min: 10000 });
    const peak = validPrice(input.peak_price_per_hour ?? current.peak_price_per_hour, 'Tarif peak', errors, { min: 10000 });
    if (Number.isInteger(price) && Number.isInteger(peak) && peak < price) errors.push('Tarif peak tidak boleh lebih murah dari tarif normal');
    const description = String(input.description ?? current.description ?? '').trim().slice(0, 300) || null;
    return { name, type, surface, price, peak, description };
  }

  function createCourt(user, input) {
    const b = I.getBranch(input.branch);
    assertBranch(user, b.id);
    const errors = [];
    const f = courtFields(input, errors);
    if (errors.length) throw new AppError(400, 'Data lapangan tidak valid', errors);
    const id = Number(db.prepare(`INSERT INTO courts (branch_id, name, type, surface, description, price_per_hour, peak_price_per_hour)
      VALUES (?,?,?,?,?,?,?)`).run(b.id, f.name, f.type, f.surface, f.description, f.price, f.peak).lastInsertRowid);
    audit(user, 'court.create', f.name, `${f.price}/${f.peak}`, b.id);
    return db.prepare('SELECT * FROM courts WHERE id = ?').get(id);
  }

  function updateCourt(user, id, input) {
    const c = db.prepare('SELECT * FROM courts WHERE id = ?').get(Number(id));
    if (!c) throw new AppError(404, 'Lapangan tidak ditemukan');
    assertBranch(user, c.branch_id);
    const errors = [];
    const f = courtFields(input, errors, c);
    const active = input.is_active === undefined ? c.is_active : (input.is_active ? 1 : 0);
    if (errors.length) throw new AppError(400, 'Data lapangan tidak valid', errors);
    if (c.is_active && !active) {
      const n = db.prepare(`SELECT COUNT(*) n FROM bookings WHERE court_id = ? AND date >= ? AND status IN ('pending','paid')`)
        .get(c.id, nowParts().date).n;
      if (n) throw new AppError(409, `${c.name} masih punya ${n} booking mendatang. Pindahkan/batalkan dulu, atau pakai blokir jadwal.`);
    }
    db.prepare(`UPDATE courts SET name = ?, type = ?, surface = ?, description = ?, price_per_hour = ?, peak_price_per_hour = ?,
      is_active = ? WHERE id = ?`).run(f.name, f.type, f.surface, f.description, f.price, f.peak, active, c.id);
    const changes = [];
    if (c.price_per_hour !== f.price || c.peak_price_per_hour !== f.peak) changes.push(`tarif ${c.price_per_hour}/${c.peak_price_per_hour} → ${f.price}/${f.peak}`);
    if (c.is_active !== active) changes.push(active ? 'diaktifkan' : 'dinonaktifkan');
    if (c.name !== f.name) changes.push(`nama "${c.name}" → "${f.name}"`);
    audit(user, 'court.update', f.name, changes.join('; ') || 'detail', c.branch_id);
    return db.prepare('SELECT * FROM courts WHERE id = ?').get(c.id);
  }

  function updateCoachRate(user, id, input) {
    const c = db.prepare('SELECT * FROM coaches WHERE id = ?').get(Number(id));
    if (!c) throw new AppError(404, 'Pelatih tidak ditemukan');
    assertBranch(user, c.branch_id);
    const errors = [];
    const price = validPrice(input.price_per_hour ?? c.price_per_hour, 'Tarif pelatih', errors, { min: 10000 });
    if (errors.length) throw new AppError(400, 'Data tidak valid', errors);
    const active = input.is_active === undefined ? c.is_active : (input.is_active ? 1 : 0);
    db.prepare('UPDATE coaches SET price_per_hour = ?, is_active = ? WHERE id = ?').run(price, active, c.id);
    audit(user, 'coach.update', c.name, `tarif ${c.price_per_hour} → ${price}${active !== c.is_active ? (active ? '; aktif' : '; nonaktif') : ''}`, c.branch_id);
    return db.prepare('SELECT id, name, level, price_per_hour, is_active FROM coaches WHERE id = ?').get(c.id);
  }

  function updateEquipment(user, id, input) {
    const e = db.prepare('SELECT * FROM equipment WHERE id = ?').get(Number(id));
    if (!e) throw new AppError(404, 'Peralatan tidak ditemukan');
    assertBranch(user, e.branch_id);
    const errors = [];
    const price = validPrice(input.price_per_session ?? e.price_per_session, 'Tarif sewa', errors, { min: 0 });
    const stock = validPrice(input.stock ?? e.stock, 'Stok', errors, { min: 0, max: 1000 });
    if (errors.length) throw new AppError(400, 'Data tidak valid', errors);
    db.prepare('UPDATE equipment SET price_per_session = ?, stock = ? WHERE id = ?').run(price, stock, e.id);
    audit(user, 'equipment.update', e.name, `tarif ${e.price_per_session} → ${price}, stok ${e.stock} → ${stock}`, e.branch_id);
    return db.prepare('SELECT id, name, category, price_per_session, stock, icon FROM equipment WHERE id = ?').get(e.id);
  }

  // ---------------------------------------------------- kalender operasional
  function listCalendarDays(user, { from, to, branch } = {}) {
    const f = isValidDate(from) ? from : nowParts().date;
    const t = isValidDate(to) ? to : addDays(f, 365);
    const ids = scopeIds(user, branch);
    return db.prepare(`SELECT d.*, br.name AS branch_name FROM calendar_days d LEFT JOIN branches br ON br.id = d.branch_id
      WHERE d.date BETWEEN ? AND ? AND (d.branch_id IS NULL OR d.branch_id IN (${ids.join(',')}))
      ORDER BY d.date, d.branch_id`).all(f, t);
  }

  function addCalendarDay(user, input) {
    const date = String(input.date || '');
    const kind = String(input.kind || '');
    const errors = [];
    if (!isValidDate(date)) errors.push('Tanggal tidak valid');
    if (!['holiday', 'closed'].includes(kind)) errors.push('Jenis harus "holiday" (libur, tarif peak) atau "closed" (tutup)');
    const note = String(input.note || '').trim().slice(0, 120);
    if (!note) errors.push('Keterangan wajib diisi (mis. "Idul Fitri", "Renovasi")');
    let branchId = null;
    if (input.branch) branchId = I.getBranch(input.branch).id;
    if (user.branch_id) { if (branchId && branchId !== user.branch_id) assertBranch(user, branchId); branchId = user.branch_id; }
    if (errors.length) throw new AppError(400, 'Data kalender tidak valid', errors);
    if (db.prepare('SELECT 1 FROM calendar_days WHERE date = ? AND kind = ? AND branch_id IS ?').get(date, kind, branchId)) {
      throw new AppError(409, 'Tanggal ini sudah tercatat dengan jenis yang sama');
    }
    const affected = kind === 'closed' ? db.prepare(`SELECT b.code, b.customer_name, b.start_hour, b.end_hour, br.name AS branch_name
      FROM bookings b JOIN branches br ON br.id = b.branch_id WHERE b.date = ? AND b.status IN ('pending','paid')
      ${branchId ? 'AND b.branch_id = ?' : ''} ORDER BY b.branch_id, b.start_hour`).all(...[date, ...(branchId ? [branchId] : [])]) : [];
    const id = Number(db.prepare('INSERT INTO calendar_days (branch_id, date, kind, note) VALUES (?,?,?,?)').run(branchId, date, kind, note).lastInsertRowid);
    audit(user, `calendar.${kind}`, date, note, branchId);
    return { ...db.prepare('SELECT * FROM calendar_days WHERE id = ?').get(id), affected_bookings: affected };
  }

  function deleteCalendarDay(user, id) {
    const d = db.prepare('SELECT * FROM calendar_days WHERE id = ?').get(Number(id));
    if (!d) throw new AppError(404, 'Data kalender tidak ditemukan');
    if (user.branch_id && d.branch_id !== user.branch_id) throw new AppError(403, 'Hari libur nasional hanya bisa diubah oleh akun pusat');
    db.prepare('DELETE FROM calendar_days WHERE id = ?').run(d.id);
    audit(user, 'calendar.delete', d.date, `${d.kind}: ${d.note}`, d.branch_id);
    return { ok: true };
  }

  /** Ringkasan sebulan untuk kalender: booking, okupansi, pendapatan, libur/tutup, blokir. */
  function calendarMonth(user, slug, month) {
    const sl = scopeSlug(user, slug) || db.prepare('SELECT slug FROM branches ORDER BY id LIMIT 1').get().slug;
    const b = I.getBranch(sl);
    const m = /^\d{4}-\d{2}$/.test(String(month || '')) ? month : nowParts().date.slice(0, 7);
    const first = `${m}-01`;
    const days = [];
    for (let d = first; d.startsWith(m); d = addDays(d, 1)) days.push(d);
    const last = days[days.length - 1];
    const courts = db.prepare('SELECT COUNT(*) n FROM courts WHERE branch_id = ? AND is_active = 1').get(b.id).n;
    const cap = courts * (b.close_hour - b.open_hour);
    const stats = db.prepare(`SELECT date, COUNT(*) n, SUM(CASE WHEN court_id IS NOT NULL THEN end_hour - start_hour ELSE 0 END) hours,
        SUM(CASE WHEN status IN ('paid','completed') THEN total_amount ELSE 0 END) revenue,
        SUM(status = 'pending') pending
      FROM bookings WHERE branch_id = ? AND date BETWEEN ? AND ? AND status IN ('pending','paid','completed') GROUP BY date`).all(b.id, first, last);
    const flags = db.prepare(`SELECT * FROM calendar_days WHERE date BETWEEN ? AND ? AND (branch_id IS NULL OR branch_id = ?)`).all(first, last, b.id);
    const blocks = db.prepare('SELECT date, COUNT(*) n FROM court_blocks WHERE branch_id = ? AND date BETWEEN ? AND ? GROUP BY date').all(b.id, first, last);
    return {
      branch: { slug: b.slug, name: b.name }, month: m, capacity_hours: cap,
      days: days.map((d) => {
        const s = stats.find((x) => x.date === d) || {};
        const f = flags.filter((x) => x.date === d);
        return {
          date: d, bookings: s.n || 0, pending: s.pending || 0, court_hours: s.hours || 0, revenue: s.revenue || 0,
          occupancy: cap ? Math.round(((s.hours || 0) / cap) * 100) : 0,
          closed: f.some((x) => x.kind === 'closed'), holiday: f.some((x) => x.kind === 'holiday'),
          note: f.map((x) => x.note).join(', ') || null,
          blocks: (blocks.find((x) => x.date === d) || {}).n || 0,
        };
      }),
    };
  }

  /** Papan harian per lapangan × jam dengan detail pemesan (khusus staf). */
  function calendarDay(user, slug, date) {
    const sl = scopeSlug(user, slug) || db.prepare('SELECT slug FROM branches ORDER BY id LIMIT 1').get().slug;
    const b = I.getBranch(sl);
    const d = isValidDate(date) ? date : nowParts().date;
    I.expireStaleBookings();
    const hours = [];
    for (let h = b.open_hour; h < b.close_hour; h++) hours.push(h);
    const courts = db.prepare('SELECT id, name, type, price_per_hour, peak_price_per_hour FROM courts WHERE branch_id = ? AND is_active = 1 ORDER BY id').all(b.id);
    const bookings = db.prepare(`SELECT b.id, b.code, b.court_id, b.coach_id, b.start_hour, b.end_hour, b.customer_name, b.customer_phone,
        b.status, b.total_amount, b.checked_in_at, b.players, b.payment_method, co.name AS coach_name, o.code AS order_code, o.source
      FROM bookings b LEFT JOIN coaches co ON co.id = b.coach_id LEFT JOIN orders o ON o.id = b.order_id
      WHERE b.branch_id = ? AND b.date = ? AND b.status IN ('pending','paid','completed') ORDER BY b.start_hour`).all(b.id, d);
    const blocks = db.prepare(`SELECT k.*, c.name AS court_name, u.name AS created_by_name FROM court_blocks k
      LEFT JOIN courts c ON c.id = k.court_id LEFT JOIN staff_users u ON u.id = k.created_by
      WHERE k.branch_id = ? AND k.date = ? ORDER BY k.start_hour`).all(b.id, d);
    const day = I.dayStatus(b.id, d);
    const now = nowParts();
    return {
      branch: { slug: b.slug, name: b.name, open_hour: b.open_hour, close_hour: b.close_hour }, date: d, hours, day,
      now_hour: now.date === d ? now.hour : null,
      peak: hours.filter((h) => I.isPeak(d, h, b)),
      courts: courts.map((c) => ({
        ...c,
        bookings: bookings.filter((x) => x.court_id === c.id),
        blocks: blocks.filter((x) => x.court_id === c.id || x.court_id == null),
      })),
      no_court: bookings.filter((x) => !x.court_id),
      blocks,
      coaches: db.prepare('SELECT id, name FROM coaches WHERE branch_id = ? AND is_active = 1 ORDER BY id').all(b.id),
      equipment: db.prepare('SELECT id, name, price_per_session, stock, icon FROM equipment WHERE branch_id = ? ORDER BY id').all(b.id),
    };
  }

  // -------------------------------------------------------- blokir jadwal
  function listBlocks(user, { branch, from, to } = {}) {
    const ids = scopeIds(user, branch);
    const f = isValidDate(from) ? from : nowParts().date;
    const t = isValidDate(to) ? to : addDays(f, 90);
    return db.prepare(`SELECT k.*, c.name AS court_name, br.name AS branch_name, br.slug AS branch_slug, u.name AS created_by_name
      FROM court_blocks k JOIN branches br ON br.id = k.branch_id LEFT JOIN courts c ON c.id = k.court_id
      LEFT JOIN staff_users u ON u.id = k.created_by
      WHERE k.branch_id IN (${ids.join(',')}) AND k.date BETWEEN ? AND ? ORDER BY k.date, k.start_hour`).all(f, t);
  }

  function createBlock(user, input) {
    const b = I.getBranch(input.branch);
    assertBranch(user, b.id);
    const errors = [];
    const date = String(input.date || '');
    const start = int(input.start_hour);
    const end = int(input.end_hour);
    const kind = String(input.kind || 'maintenance');
    const weeks = int(input.repeat_weeks || 1);
    let court = null;
    if (input.court_id) {
      court = db.prepare('SELECT * FROM courts WHERE id = ? AND branch_id = ?').get(Number(input.court_id), b.id);
      if (!court) errors.push('Lapangan tidak ditemukan di cabang ini');
    }
    if (!isValidDate(date)) errors.push('Tanggal tidak valid');
    else if (diffDays(nowParts().date, date) < 0) errors.push('Tanggal sudah lewat');
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < b.open_hour || end > b.close_hour || end <= start) {
      errors.push(`Jam harus di dalam jam operasional ${pad(b.open_hour)}.00–${pad(b.close_hour)}.00`);
    }
    if (!BLOCK_KINDS[kind]) errors.push('Jenis blokir tidak dikenal');
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 26) errors.push('Ulangi mingguan 1–26 kali');
    const reason = String(input.reason || '').trim().slice(0, 120);
    if (!reason) errors.push('Alasan wajib diisi');
    if (errors.length) throw new AppError(400, 'Data blokir tidak valid', errors);
    const dates = Array.from({ length: weeks }, (_, i) => addDays(date, i * 7));
    return transaction(db, () => {
      const clashes = [];
      for (const d of dates) {
        const rows = db.prepare(`SELECT b.code, b.customer_name, b.start_hour, b.end_hour, c.name AS court_name FROM bookings b
          JOIN courts c ON c.id = b.court_id WHERE b.branch_id = ? AND b.date = ? AND b.status IN ('pending','paid')
          AND b.start_hour < ? AND b.end_hour > ? ${court ? 'AND b.court_id = ?' : ''}`)
          .all(...[b.id, d, end, start, ...(court ? [court.id] : [])]);
        for (const r of rows) clashes.push(`${d} ${pad(r.start_hour)}.00–${pad(r.end_hour)}.00 ${r.court_name}: ${r.code} (${r.customer_name})`);
      }
      if (clashes.length) {
        throw new AppError(409, 'Jadwal yang diblokir sudah ada booking. Reschedule atau batalkan dulu booking berikut:', clashes.slice(0, 20));
      }
      const ins = db.prepare(`INSERT INTO court_blocks (branch_id, court_id, date, start_hour, end_hour, kind, reason, created_by)
        VALUES (?,?,?,?,?,?,?,?)`);
      const ids = dates.map((d) => Number(ins.run(b.id, court ? court.id : null, d, start, end, kind, reason, user.id).lastInsertRowid));
      audit(user, 'block.create', court ? court.name : `Semua lapangan ${b.name}`,
        `${dates[0]}${weeks > 1 ? ` (+${weeks - 1} minggu)` : ''} ${pad(start)}–${pad(end)} ${BLOCK_KINDS[kind]}: ${reason}`, b.id);
      return { created: ids.length, ids };
    });
  }

  function deleteBlock(user, id) {
    const k = db.prepare('SELECT * FROM court_blocks WHERE id = ?').get(Number(id));
    if (!k) throw new AppError(404, 'Blokir tidak ditemukan');
    assertBranch(user, k.branch_id);
    db.prepare('DELETE FROM court_blocks WHERE id = ?').run(k.id);
    audit(user, 'block.delete', `#${k.id}`, `${k.date} ${pad(k.start_hour)}–${pad(k.end_hour)} ${k.reason || ''}`, k.branch_id);
    return { ok: true };
  }

  // -------------------------------------------------------------- walk-in
  function walkin(user, input) {
    const b = I.getBranch(input.branch);
    assertBranch(user, b.id);
    const name = String(input.customer_name || '').trim();
    const rawPhone = String(input.customer_phone || '').trim();
    const errors = [];
    if (name.length < 2 || name.length > 80) errors.push('Nama pelanggan wajib diisi (2–80 karakter)');
    let phone = '-';
    if (rawPhone) {
      phone = I.normalizePhone(rawPhone);
      if (!phone) errors.push('Nomor HP tidak valid (boleh dikosongkan untuk walk-in)');
    }
    const payNow = input.pay_now !== false;
    const method = String(input.payment_method || 'cash');
    if (payNow && !WALKIN_METHODS[method]) errors.push('Metode pembayaran kasir tidak dikenal');
    const items = (Array.isArray(input.items) ? input.items : []).map((it) => ({ ...it, branch: b.slug, notes: input.notes }));
    if (!items.length) errors.push('Pilih minimal satu slot');
    if (errors.length) throw new AppError(400, 'Data walk-in tidak valid', errors);
    const r = I.processCart(items, { name, phone, email: null }, true, { walkin: true, userId: user.id });
    if (!r.ok) {
      const bad = r.results.filter((x) => !x.ok);
      throw new AppError(409, 'Slot tidak tersedia', bad.flatMap((x) => (x.details.length ? x.details : [x.error]).map((d) => (items.length > 1 ? `Slot ${x.index + 1}: ${d}` : d))));
    }
    const order = I.getOrderRow(r.orderId);
    if (payNow) I.payments.recordManual('order', { id: order.id, code: order.code, amount: order.total_amount }, method);
    audit(user, 'walkin', order.code, `${items.length} slot · ${order.total_amount} · ${payNow ? WALKIN_METHODS[method] : 'belum bayar'}`, b.id);
    return I.orderView(I.getOrderRow(order.id));
  }

  // ------------------------------------------------- transaksi & refund
  function refundedFor(type, id) {
    return db.prepare('SELECT COALESCE(SUM(amount),0) v FROM refunds WHERE ref_type = ? AND ref_id = ?').get(type, id).v;
  }

  function listTransactions(user, { from, to, branch, type, status, q, source } = {}) {
    I.expireStaleBookings();
    const ids = scopeIds(user, branch);
    const f = isValidDate(from) ? from : addDays(nowParts().date, -6);
    const t = isValidDate(to) ? to : nowParts().date;
    const like = q ? `%${String(q).trim()}%` : null;
    // Total dihitung dari semua transaksi pada periode; tabel hanya mengirim 500 terbaru.
    const lim = 5000;
    const rows = [];
    if (!type || type === 'order') {
      const orders = db.prepare(`SELECT o.*, date(o.created_at, '+7 hours') AS tdate,
          (SELECT group_concat(DISTINCT br.name) FROM bookings b JOIN branches br ON br.id = b.branch_id WHERE b.order_id = o.id) AS branch_names,
          (SELECT COUNT(*) FROM bookings b WHERE b.order_id = o.id) AS items,
          (SELECT group_concat(b.code, ', ') FROM bookings b WHERE b.order_id = o.id) AS booking_codes,
          (SELECT MIN(branch_id) FROM bookings b WHERE b.order_id = o.id) AS branch_id,
          u.name AS created_by_name
        FROM orders o LEFT JOIN staff_users u ON u.id = o.created_by
        WHERE date(o.created_at, '+7 hours') BETWEEN ? AND ?
          AND EXISTS (SELECT 1 FROM bookings b WHERE b.order_id = o.id AND b.branch_id IN (${ids.join(',')}))
          ${like ? 'AND (o.code LIKE ? OR o.customer_name LIKE ? OR o.customer_phone LIKE ? OR EXISTS (SELECT 1 FROM bookings b WHERE b.order_id = o.id AND b.code LIKE ?))' : ''}
        ORDER BY o.created_at DESC, o.id DESC LIMIT ${lim}`).all(...[f, t, ...(like ? [like, like, like, like] : [])]);
      for (const o of orders) {
        const deposit = db.prepare("SELECT COALESCE(SUM(amount),0) v FROM payments WHERE ref_type='order' AND ref_id = ? AND status='paid'").get(o.id).v;
        const cancelledPaid = db.prepare(`SELECT COALESCE(SUM(total_amount),0) v FROM bookings WHERE order_id = ? AND status = 'cancelled' AND paid_at IS NOT NULL`).get(o.id).v;
        const refunded = refundedFor('order', o.id) + db.prepare(`SELECT COALESCE(SUM(r.amount),0) v FROM refunds r JOIN bookings b ON b.id = r.ref_id
          WHERE r.ref_type = 'booking' AND b.order_id = ?`).get(o.id).v;
        const owed = (['expired', 'cancelled'].includes(o.status) ? deposit : cancelledPaid) - refunded;
        rows.push({
          type: 'order', id: o.id, code: o.code, branch_id: o.branch_id, branch_names: o.branch_names, items: o.items, booking_codes: o.booking_codes,
          customer_name: o.customer_name, customer_phone: o.customer_phone, amount: o.total_amount, status: o.status,
          method: o.payment_method, source: o.source, created_by_name: o.created_by_name, created_at: o.created_at, paid_at: o.paid_at,
          note: o.note, refunded, refund_due: Math.max(0, owed),
        });
      }
      // Booking lama tanpa pesanan (data contoh / API lama).
      const singles = db.prepare(`SELECT b.*, br.name AS branch_name FROM bookings b JOIN branches br ON br.id = b.branch_id
        WHERE b.order_id IS NULL AND b.branch_id IN (${ids.join(',')}) AND date(b.created_at, '+7 hours') BETWEEN ? AND ?
          ${like ? 'AND (b.code LIKE ? OR b.customer_name LIKE ? OR b.customer_phone LIKE ?)' : ''}
        ORDER BY b.created_at DESC, b.id DESC LIMIT ${lim}`).all(...[f, t, ...(like ? [like, like, like] : [])]);
      for (const b of singles) {
        const refunded = refundedFor('booking', b.id);
        rows.push({
          type: 'booking', id: b.id, code: b.code, branch_id: b.branch_id, branch_names: b.branch_name, items: 1, booking_codes: b.code,
          customer_name: b.customer_name, customer_phone: b.customer_phone, amount: b.total_amount, status: b.status,
          method: b.payment_method, source: 'online', created_at: b.created_at, paid_at: b.paid_at, refunded,
          refund_due: b.status === 'cancelled' && b.paid_at ? Math.max(0, b.total_amount - refunded) : 0,
        });
      }
    }
    if (!type || type === 'fnb') {
      const fnbRows = db.prepare(`SELECT o.*, br.name AS branch_name FROM fnb_orders o JOIN branches br ON br.id = o.branch_id
        WHERE o.branch_id IN (${ids.join(',')}) AND date(o.created_at, '+7 hours') BETWEEN ? AND ?
          ${like ? 'AND (o.code LIKE ? OR o.customer_name LIKE ? OR o.customer_phone LIKE ?)' : ''}
        ORDER BY o.created_at DESC, o.id DESC LIMIT ${lim}`).all(...[f, t, ...(like ? [like, like, like] : [])]);
      for (const o of fnbRows) {
        const refunded = refundedFor('fnb', o.id);
        rows.push({
          type: 'fnb', id: o.id, code: o.code, branch_id: o.branch_id, branch_names: o.branch_name, items: null,
          customer_name: o.customer_name, customer_phone: o.customer_phone, amount: o.total,
          status: o.status === 'cancelled' ? 'cancelled' : o.payment_status === 'paid' ? 'paid' : 'pending',
          kitchen_status: o.status, method: o.payment_method, source: o.service_type, created_at: o.created_at, paid_at: o.paid_at, refunded,
          refund_due: o.status === 'cancelled' && o.payment_status === 'paid' ? Math.max(0, o.total - refunded) : 0,
        });
      }
    }
    let out = rows;
    if (status === 'refund') out = out.filter((r) => r.refund_due > 0);
    else if (status) out = out.filter((r) => r.status === status);
    if (source) out = out.filter((r) => r.source === source);
    out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const sum = (fn) => out.filter(fn).reduce((s, r) => s + r.amount, 0);
    return {
      from: f, to: t,
      totals: {
        count: out.length,
        paid: sum((r) => ['paid', 'completed'].includes(r.status)),
        pending: sum((r) => r.status === 'pending'),
        refund_due: out.reduce((s, r) => s + r.refund_due, 0),
        refunded: out.reduce((s, r) => s + r.refunded, 0),
      },
      rows: out.slice(0, 500),
    };
  }

  function transactionDetail(user, type, code) {
    if (type === 'fnb') {
      const o = db.prepare('SELECT * FROM fnb_orders WHERE code = ?').get(String(code).toUpperCase());
      if (!o) throw new AppError(404, 'Transaksi tidak ditemukan');
      assertBranch(user, o.branch_id);
      return {
        type, order: o, items: db.prepare('SELECT name, qty, unit_price, subtotal FROM fnb_order_items WHERE order_id = ?').all(o.id),
        payments: db.prepare("SELECT * FROM payments WHERE ref_type = 'fnb' AND ref_id = ? ORDER BY id").all(o.id).map(paymentRow),
        refunds: db.prepare("SELECT * FROM refunds WHERE ref_type = 'fnb' AND ref_id = ?").all(o.id),
      };
    }
    let order = null;
    let bookings;
    if (type === 'order') {
      order = db.prepare('SELECT * FROM orders WHERE code = ?').get(String(code).toUpperCase());
      if (!order) throw new AppError(404, 'Transaksi tidak ditemukan');
      bookings = db.prepare('SELECT id FROM bookings WHERE order_id = ? ORDER BY id').all(order.id).map((r) => I.getBookingById(r.id));
    } else {
      const b = db.prepare('SELECT id FROM bookings WHERE code = ?').get(String(code).toUpperCase());
      if (!b) throw new AppError(404, 'Transaksi tidak ditemukan');
      bookings = [I.getBookingById(b.id)];
    }
    if (user.branch_id && !bookings.some((b) => b.branch_id === user.branch_id)) assertBranch(user, bookings[0].branch_id);
    const bIds = bookings.map((b) => b.id).join(',') || '0';
    return {
      type, order,
      bookings: bookings.map((b) => ({
        id: b.id, code: b.code, branch_name: b.branch_name, court_name: b.court_name, coach_name: b.coach_name, date: b.date,
        customer_name: b.customer_name, customer_phone: b.customer_phone, created_at: b.created_at,
        start_hour: b.start_hour, end_hour: b.end_hour, status: b.status, total_amount: b.total_amount, checked_in_at: b.checked_in_at,
        reschedule_count: b.reschedule_count, equipment: b.equipment, paid_at: b.paid_at,
      })),
      payments: order ? db.prepare("SELECT * FROM payments WHERE ref_type = 'order' AND ref_id = ? ORDER BY id").all(order.id).map(paymentRow) : [],
      refunds: db.prepare(`SELECT * FROM refunds WHERE (ref_type = 'booking' AND ref_id IN (${bIds}))
        ${order ? `OR (ref_type = 'order' AND ref_id = ${Number(order.id)})` : ''} ORDER BY id`).all(),
      events: db.prepare(`SELECT e.*, b.code FROM booking_events e JOIN bookings b ON b.id = e.booking_id WHERE e.booking_id IN (${bIds}) ORDER BY e.id`).all(),
    };
  }

  function paymentRow(p) {
    return {
      id: p.id, provider: p.provider, method: p.method, external_id: p.external_id, amount: p.amount, status: p.status,
      created_at: p.created_at, paid_at: p.paid_at, va_number: p.va_number, bank: p.bank,
    };
  }

  function payTransaction(user, type, code, method) {
    if (!WALKIN_METHODS[method]) throw new AppError(400, 'Metode pembayaran kasir tidak dikenal');
    if (type === 'order') {
      const o = db.prepare('SELECT * FROM orders WHERE code = ?').get(String(code).toUpperCase());
      if (!o) throw new AppError(404, 'Pesanan tidak ditemukan');
      const bId = db.prepare('SELECT branch_id FROM bookings WHERE order_id = ? ORDER BY id LIMIT 1').get(o.id);
      assertBranch(user, bId && bId.branch_id);
      I.expireStaleBookings();
      const fresh = I.getOrderRow(o.id);
      if (fresh.status !== 'pending') throw new AppError(409, `Pesanan berstatus "${fresh.status}", tidak bisa dibayar di kasir`);
      I.payments.recordManual('order', { id: o.id, code: o.code, amount: o.total_amount }, method);
      audit(user, 'transaction.pay', o.code, `${WALKIN_METHODS[method]} ${o.total_amount}`, bId && bId.branch_id);
      return transactionDetail(user, 'order', o.code);
    }
    if (type === 'fnb') {
      const o = db.prepare('SELECT * FROM fnb_orders WHERE code = ?').get(String(code).toUpperCase());
      if (!o) throw new AppError(404, 'Pesanan tidak ditemukan');
      assertBranch(user, o.branch_id);
      svc.adminFnbSetStatus(o.id, 'paid', method);
      audit(user, 'transaction.pay', o.code, `${WALKIN_METHODS[method]} ${o.total}`, o.branch_id);
      return transactionDetail(user, 'fnb', o.code);
    }
    throw new AppError(400, 'Jenis transaksi tidak didukung');
  }

  function cancelTransaction(user, type, code, reason) {
    const why = String(reason || '').trim().slice(0, 120);
    if (!why) throw new AppError(400, 'Alasan pembatalan wajib diisi');
    if (type === 'order') {
      const o = db.prepare('SELECT * FROM orders WHERE code = ?').get(String(code).toUpperCase());
      if (!o) throw new AppError(404, 'Pesanan tidak ditemukan');
      const bks = db.prepare('SELECT * FROM bookings WHERE order_id = ?').all(o.id);
      for (const b of bks) assertBranch(user, b.branch_id);
      if (o.status === 'pending') I.cancelOrderRow(o, why);
      else if (o.status === 'paid') {
        transaction(db, () => {
          for (const b of bks.filter((x) => x.status === 'paid')) {
            db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ?").run(b.id);
            I.logEvent(b.id, 'cancelled', `Dibatalkan ${user.name}: ${why}`);
          }
        });
        db.prepare(`UPDATE fnb_orders SET status = 'cancelled', cancelled_at = datetime('now'), updated_at = datetime('now')
          WHERE status = 'received' AND booking_id IN (SELECT id FROM bookings WHERE order_id = ? AND status = 'cancelled')`).run(o.id);
      } else throw new AppError(409, `Pesanan berstatus "${o.status}"`);
      audit(user, 'transaction.cancel', o.code, why, bks[0] && bks[0].branch_id);
      return transactionDetail(user, 'order', o.code);
    }
    if (type === 'fnb') {
      const o = db.prepare('SELECT * FROM fnb_orders WHERE code = ?').get(String(code).toUpperCase());
      if (!o) throw new AppError(404, 'Pesanan tidak ditemukan');
      assertBranch(user, o.branch_id);
      if (o.status === 'cancelled') throw new AppError(409, 'Pesanan sudah dibatalkan');
      if (o.status === 'served') throw new AppError(409, 'Pesanan sudah disajikan; catat refund bila perlu');
      db.prepare("UPDATE fnb_orders SET status = 'cancelled', cancelled_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(o.id);
      audit(user, 'transaction.cancel', o.code, why, o.branch_id);
      return transactionDetail(user, 'fnb', o.code);
    }
    throw new AppError(400, 'Jenis transaksi tidak didukung');
  }

  function createRefund(user, input) {
    const type = String(input.type || '');
    const code = String(input.code || '').trim().toUpperCase();
    const method = String(input.method || 'transfer');
    const note = String(input.note || '').trim().slice(0, 200);
    if (!REFUND_METHODS[method]) throw new AppError(400, 'Metode refund: cash atau transfer');
    let refs = []; // [{ref_type, ref_id, ref_code, branch_id, due}]
    if (type === 'order') {
      const o = db.prepare('SELECT * FROM orders WHERE code = ?').get(code);
      if (!o) throw new AppError(404, 'Pesanan tidak ditemukan');
      if (['expired', 'cancelled'].includes(o.status)) {
        const paid = db.prepare("SELECT COALESCE(SUM(amount),0) v FROM payments WHERE ref_type='order' AND ref_id = ? AND status='paid'").get(o.id).v;
        const br = db.prepare('SELECT branch_id FROM bookings WHERE order_id = ? ORDER BY id LIMIT 1').get(o.id);
        refs = [{ ref_type: 'order', ref_id: o.id, ref_code: o.code, branch_id: br.branch_id, due: paid - refundedFor('order', o.id) }];
      } else {
        refs = db.prepare("SELECT * FROM bookings WHERE order_id = ? AND status = 'cancelled' AND paid_at IS NOT NULL ORDER BY id").all(o.id)
          .map((b) => ({ ref_type: 'booking', ref_id: b.id, ref_code: b.code, branch_id: b.branch_id, due: b.total_amount - refundedFor('booking', b.id) }));
      }
    } else if (type === 'booking') {
      const b = db.prepare('SELECT * FROM bookings WHERE code = ?').get(code);
      if (!b) throw new AppError(404, 'Booking tidak ditemukan');
      if (b.status !== 'cancelled' || !b.paid_at) throw new AppError(409, 'Refund hanya untuk booking lunas yang sudah dibatalkan');
      refs = [{ ref_type: 'booking', ref_id: b.id, ref_code: b.code, branch_id: b.branch_id, due: b.total_amount - refundedFor('booking', b.id) }];
    } else if (type === 'fnb') {
      const o = db.prepare('SELECT * FROM fnb_orders WHERE code = ?').get(code);
      if (!o) throw new AppError(404, 'Pesanan tidak ditemukan');
      if (o.status !== 'cancelled' || o.payment_status !== 'paid') throw new AppError(409, 'Refund hanya untuk pesanan lunas yang sudah dibatalkan');
      refs = [{ ref_type: 'fnb', ref_id: o.id, ref_code: o.code, branch_id: o.branch_id, due: o.total - refundedFor('fnb', o.id) }];
    } else throw new AppError(400, 'Jenis transaksi tidak didukung');
    refs = refs.filter((r) => r.due > 0);
    for (const r of refs) assertBranch(user, r.branch_id);
    const due = refs.reduce((s, r) => s + r.due, 0);
    if (!due) throw new AppError(409, 'Tidak ada dana yang perlu dikembalikan untuk transaksi ini');
    let amount = input.amount === undefined || input.amount === '' ? due : int(input.amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount > due) {
      throw new AppError(400, `Nominal refund 1–${due.toLocaleString('id-ID')}`);
    }
    transaction(db, () => {
      for (const r of refs) {
        if (amount <= 0) break;
        const part = Math.min(amount, r.due);
        db.prepare('INSERT INTO refunds (ref_type, ref_id, ref_code, branch_id, amount, method, note, created_by) VALUES (?,?,?,?,?,?,?,?)')
          .run(r.ref_type, r.ref_id, r.ref_code, r.branch_id, part, method, note || null, user.id);
        if (r.ref_type === 'booking') I.logEvent(r.ref_id, 'refunded', `${I.rupiah(part)} via ${REFUND_METHODS[method]}${note ? ` — ${note}` : ''}`);
        amount -= part;
      }
    });
    audit(user, 'refund', code, `${input.amount || due} via ${REFUND_METHODS[method]}${note ? `: ${note}` : ''}`, refs[0].branch_id);
    return { ok: true, refunded: Number(input.amount || due) };
  }

  // ------------------------------------------------ laporan pendapatan
  function revenueReport(user, { from, to, branch } = {}) {
    const today = nowParts().date;
    const t = isValidDate(to) ? to : today;
    const f = isValidDate(from) ? from : `${t.slice(0, 7)}-01`;
    if (diffDays(f, t) < 0) throw new AppError(400, 'Tanggal awal harus sebelum tanggal akhir');
    if (diffDays(f, t) > 366) throw new AppError(400, 'Rentang laporan maksimal 1 tahun');
    const ids = scopeIds(user, branch);
    const days = [];
    for (let d = f; d <= t; d = addDays(d, 1)) days.push(d);
    const branches = db.prepare(`SELECT * FROM branches WHERE id IN (${ids.join(',')}) ORDER BY id`).all();
    const inB = `IN (${ids.join(',')})`;

    // Kapasitas: lapangan aktif × jam buka, dikurangi hari tutup & jam diblokir.
    const capFor = (b, d) => {
      const courts = db.prepare('SELECT COUNT(*) n FROM courts WHERE branch_id = ? AND is_active = 1').get(b.id).n;
      if (I.dayStatus(b.id, d).closed) return 0;
      let cap = courts * (b.close_hour - b.open_hour);
      const blocks = db.prepare('SELECT court_id, start_hour, end_hour FROM court_blocks WHERE branch_id = ? AND date = ?').all(b.id, d);
      for (const k of blocks) cap -= (k.end_hour - k.start_hour) * (k.court_id ? 1 : courts);
      return Math.max(0, cap);
    };
    const bk = db.prepare(`SELECT branch_id, date, court_id, start_hour, end_hour, court_amount, coach_amount, equipment_amount, total_amount,
        payment_method, (SELECT source FROM orders o WHERE o.id = b.order_id) AS source
      FROM bookings b WHERE branch_id ${inB} AND date BETWEEN ? AND ? AND status IN ('paid','completed')`).all(f, t);
    const fnbRows = db.prepare(`SELECT branch_id, order_date AS date, subtotal, service_charge, tax, total, payment_method FROM fnb_orders
      WHERE branch_id ${inB} AND order_date BETWEEN ? AND ? AND payment_status = 'paid' AND status <> 'cancelled'`).all(f, t);
    const refunds = db.prepare(`SELECT branch_id, date(created_at, '+7 hours') AS date, amount FROM refunds
      WHERE branch_id ${inB} AND date(created_at, '+7 hours') BETWEEN ? AND ?`).all(f, t);

    const perBranch = branches.map((b) => {
      const B = bk.filter((x) => x.branch_id === b.id);
      const F = fnbRows.filter((x) => x.branch_id === b.id);
      const R = refunds.filter((x) => x.branch_id === b.id);
      const capacity = days.reduce((s, d) => s + capFor(b, d), 0);
      const hours = B.filter((x) => x.court_id).reduce((s, x) => s + x.end_hour - x.start_hour, 0);
      const court = B.reduce((s, x) => s + x.court_amount, 0);
      const coach = B.reduce((s, x) => s + x.coach_amount, 0);
      const equipment = B.reduce((s, x) => s + x.equipment_amount, 0);
      const fnb = F.reduce((s, x) => s + x.subtotal + x.service_charge, 0);
      const pb1 = F.reduce((s, x) => s + x.tax, 0);
      const refund = R.reduce((s, x) => s + x.amount, 0);
      const gross = court + coach + equipment + fnb;
      return {
        id: b.id, slug: b.slug, name: b.name, bookings: B.length, court_hours: hours, capacity_hours: capacity,
        occupancy: capacity ? Math.round((hours / capacity) * 1000) / 10 : 0,
        revenue: { court, coach, equipment, fnb, gross, refund, net: gross - refund }, pb1,
        avg_per_booking: B.length ? Math.round((court + coach + equipment) / B.length) : 0,
        revpah: capacity ? Math.round(court / capacity) : 0,
      };
    });
    const daily = days.map((d) => {
      const B = bk.filter((x) => x.date === d);
      const F = fnbRows.filter((x) => x.date === d);
      const cap = branches.reduce((s, b) => s + capFor(b, d), 0);
      const hours = B.filter((x) => x.court_id).reduce((s, x) => s + x.end_hour - x.start_hour, 0);
      return {
        date: d, bookings: B.length, court_hours: hours, capacity_hours: cap, occupancy: cap ? Math.round((hours / cap) * 1000) / 10 : 0,
        booking_revenue: B.reduce((s, x) => s + x.total_amount, 0), fnb_revenue: F.reduce((s, x) => s + x.subtotal + x.service_charge, 0),
      };
    });
    // Okupansi per lapangan dan per jam.
    const courts = db.prepare(`SELECT c.id, c.name, c.branch_id, br.name AS branch_name, br.open_hour, br.close_hour FROM courts c
      JOIN branches br ON br.id = c.branch_id WHERE c.branch_id ${inB} AND c.is_active = 1 ORDER BY c.branch_id, c.id`).all();
    const perCourt = courts.map((c) => {
      const B = bk.filter((x) => x.court_id === c.id);
      const hours = B.reduce((s, x) => s + x.end_hour - x.start_hour, 0);
      const cap = days.length * (c.close_hour - c.open_hour);
      return { id: c.id, name: c.name, branch_name: c.branch_name, bookings: B.length, hours, occupancy: cap ? Math.round((hours / cap) * 1000) / 10 : 0, revenue: B.reduce((s, x) => s + x.court_amount, 0) };
    });
    const minH = Math.min(...branches.map((b) => b.open_hour));
    const maxH = Math.max(...branches.map((b) => b.close_hour));
    const byHour = [];
    for (let h = minH; h < maxH; h++) {
      const cap = branches.filter((b) => h >= b.open_hour && h < b.close_hour)
        .reduce((s, b) => s + courts.filter((c) => c.branch_id === b.id).length * days.length, 0);
      const used = bk.filter((x) => x.court_id && x.start_hour <= h && x.end_hour > h).length;
      byHour.push({ hour: h, used, capacity: cap, occupancy: cap ? Math.round((used / cap) * 1000) / 10 : 0 });
    }
    const methods = {};
    for (const x of [...bk.map((b) => [b.payment_method, b.total_amount]), ...fnbRows.map((o) => [o.payment_method, o.total])]) {
      const k = x[0] || 'lainnya';
      methods[k] = (methods[k] || 0) + x[1];
    }
    const sources = {};
    for (const x of bk) { const k = x.source || 'online'; sources[k] = sources[k] || { bookings: 0, revenue: 0 }; sources[k].bookings += 1; sources[k].revenue += x.total_amount; }
    const tot = (k) => perBranch.reduce((s, b) => s + b.revenue[k], 0);
    const capT = perBranch.reduce((s, b) => s + b.capacity_hours, 0);
    const hrsT = perBranch.reduce((s, b) => s + b.court_hours, 0);
    return {
      from: f, to: t, days: days.length,
      totals: {
        bookings: perBranch.reduce((s, b) => s + b.bookings, 0), court_hours: hrsT, capacity_hours: capT,
        occupancy: capT ? Math.round((hrsT / capT) * 1000) / 10 : 0,
        revenue: { court: tot('court'), coach: tot('coach'), equipment: tot('equipment'), fnb: tot('fnb'), gross: tot('gross'), refund: tot('refund'), net: tot('net') },
        pb1: perBranch.reduce((s, b) => s + b.pb1, 0),
      },
      branches: perBranch, daily, courts: perCourt, by_hour: byHour, methods, sources,
    };
  }

  // ------------------------------------------------------ laporan keuangan
  function financeScope(user, branch) {
    acc.sync();
    const ids = scopeIds(user, branch);
    const branches = db.prepare(`SELECT id, slug, name FROM branches WHERE id IN (${ids.join(',')}) ORDER BY id`).all();
    return { ids, branches };
  }
  function period({ from, to }) {
    const today = nowParts().date;
    const t = isValidDate(to) ? to : today;
    const f = isValidDate(from) ? from : `${t.slice(0, 7)}-01`;
    if (f > t) throw new AppError(400, 'Tanggal awal harus sebelum tanggal akhir');
    return { from: f, to: t };
  }
  function financeReport(user, kind, query = {}) {
    const { ids, branches } = financeScope(user, query.branch);
    const p = period(query);
    const base = { kind, branches, consolidated: branches.length > 1, generated_at: new Date().toISOString() };
    if (kind === 'pnl') return { ...base, ...acc.profitLoss({ ...p, branchIds: ids }) };
    if (kind === 'balance') return { ...base, ...acc.balanceSheet({ asOf: p.to, branchIds: ids }) };
    if (kind === 'cashflow') return { ...base, ...acc.cashFlow({ ...p, branchIds: ids }) };
    if (kind === 'trial') return { ...base, ...acc.trialBalance({ to: p.to, branchIds: ids }) };
    if (kind === 'journals') return { ...base, ...p, entries: acc.listJournals({ ...p, branchIds: ids, source: query.source || null }) };
    throw new AppError(404, 'Jenis laporan tidak dikenal');
  }

  function createJournal(user, input) {
    const b = I.getBranch(input.branch);
    assertBranch(user, b.id);
    const id = acc.createManualJournal({ branchId: b.id, date: input.date, memo: input.memo, lines: input.lines, userId: user.id });
    audit(user, 'journal.create', `#${id}`, input.memo, b.id);
    return { id };
  }
  function deleteJournal(user, id) {
    const e = db.prepare('SELECT * FROM journal_entries WHERE id = ?').get(Number(id));
    if (!e) throw new AppError(404, 'Jurnal tidak ditemukan');
    assertBranch(user, e.branch_id);
    acc.deleteManualJournal(id);
    audit(user, 'journal.delete', `#${e.id}`, e.memo, e.branch_id);
    return { ok: true };
  }

  // --------------------------------------- pemeriksaan akses entitas lama
  function branchOfBooking(id) { return (db.prepare('SELECT branch_id FROM bookings WHERE id = ?').get(Number(id)) || {}).branch_id; }
  function branchOfBookingCode(code) { return (db.prepare('SELECT branch_id FROM bookings WHERE code = ?').get(String(code || '').toUpperCase()) || {}).branch_id; }
  function branchOfFnb(id) { return (db.prepare('SELECT branch_id FROM fnb_orders WHERE id = ?').get(Number(id)) || {}).branch_id; }
  function branchOfMenuItem(id) {
    return (db.prepare('SELECT r.branch_id FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id WHERE m.id = ?').get(Number(id)) || {}).branch_id;
  }
  function notificationsFor(user, opts) {
    const rows = svc.adminNotifications({ ...opts, limit: user.branch_id ? 300 : opts.limit });
    if (!user.branch_id) return rows;
    const codes = new Set(db.prepare(`SELECT code FROM bookings WHERE branch_id = ? UNION SELECT code FROM fnb_orders WHERE branch_id = ?
      UNION SELECT o.code FROM orders o WHERE EXISTS (SELECT 1 FROM bookings b WHERE b.order_id = o.id AND b.branch_id = ?)`)
      .all(user.branch_id, user.branch_id, user.branch_id).map((r) => r.code));
    return rows.filter((n) => codes.has(n.ref_code)).slice(0, Number(opts.limit) || 100);
  }

  function meta() {
    return {
      roles: Object.fromEntries(Object.entries(ROLES).map(([k, v]) => [k, { label: v.label, desc: v.desc, perms: v.perms }])),
      permissions: PERMISSIONS, walkin_methods: WALKIN_METHODS, refund_methods: REFUND_METHODS, block_kinds: BLOCK_KINDS,
      accounts: acc.accounts(),
      branches: db.prepare('SELECT id, slug, name, open_hour, close_hour FROM branches ORDER BY id').all(),
    };
  }

  return {
    ROLES, PERMISSIONS, accounting: acc,
    ensureOwner, seedDemoUsers, seedDemoCalendar, login, authenticate, logout, can, scopeIds, scopeSlug, assertBranch, audit, listAudit,
    listUsers, createUser, updateUser, changeOwnPassword, summary, meta,
    masterCourts, saveBranchTariff, createCourt, updateCourt, updateCoachRate, updateEquipment,
    listCalendarDays, addCalendarDay, deleteCalendarDay, calendarMonth, calendarDay,
    listBlocks, createBlock, deleteBlock, walkin,
    listTransactions, transactionDetail, payTransaction, cancelTransaction, createRefund,
    revenueReport, financeReport, createJournal, deleteJournal,
    branchOfBooking, branchOfBookingCode, branchOfFnb, branchOfMenuItem, notificationsFor,
  };
}

module.exports = { createBackOffice, ROLES, PERMISSIONS, hashPassword, verifyPassword };
