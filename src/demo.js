'use strict';
/**
 * Data contoh (dummy) yang "hidup" untuk mode demo (SEED_DEMO_BOOKINGS ≠ false).
 *
 * Supaya semua layar punya data yang masuk akal dan saling cocok:
 *  - Booking online (keranjang multi-slot, QRIS/VA) mulai awal bulan lalu sampai 14 hari ke depan,
 *    lengkap dengan pembayaran, pelatih, sewa alat, reschedule, pesanan hangus/batal, refund.
 *  - Walk-in kasir, check-in e-tiket, pesanan restoran (F&B) per jam — hanya untuk jam yang sudah lewat,
 *    jadi hari ini terus bertambah seiring waktu (dijalankan ulang tiap beberapa menit).
 *  - Blokir maintenance rutin, satu event, satu hari tutup, notifikasi WhatsApp, jejak audit staf.
 *  - Jurnal beban bulanan, HPP F&B, setoran PB1 & bagi hasil pelatih dari angka transaksi sungguhan.
 *
 * Semua baris contoh dicatat di tabel demo_refs. Nomor HP pelanggan contoh memakai awalan 0800
 * (bukan nomor seluler) sehingga tidak pernah terkirim WhatsApp ke orang sungguhan.
 * Matikan di produksi: SEED_DEMO_BOOKINGS=false.
 */
const crypto = require('node:crypto');
const { transaction } = require('./db');
const { nowParts, addDays, dayOfWeek } = require('./time');

const STATE_KEY = 'demo_fill_v1';
const AHEAD_DAYS = 14;
const DEMO_TAG = '(data contoh)';

const FIRST = ['Andi', 'Bella', 'Chandra', 'Dewi', 'Eko', 'Fitri', 'Gilang', 'Hana', 'Indra', 'Joko', 'Kartika', 'Lukman',
  'Maya', 'Nanda', 'Oki', 'Putri', 'Raka', 'Sari', 'Tegar', 'Umi', 'Vino', 'Wulan', 'Yudha', 'Zahra', 'Bayu', 'Citra',
  'Dimas', 'Elsa', 'Farhan', 'Gita', 'Hendra', 'Intan', 'Kevin', 'Laras', 'Mario', 'Nadia', 'Rizky', 'Tiara', 'Wira', 'Yasmin'];
const LAST = ['Saputra', 'Kurnia', 'Wijaya', 'Lestari', 'Prasetyo', 'Handayani', 'Ramadhan', 'Pertiwi', 'Gunawan', 'Susilo',
  'Sari', 'Hakim', 'Halim', 'Maharani', 'Pratama', 'Santoso', 'Tanjung', 'Siregar', 'Nugroho', 'Hartono'];
const ONLINE_METHODS = [['qris', 0.55], ['va_bca', 0.15], ['va_mandiri', 0.1], ['va_bni', 0.08], ['va_bri', 0.08], ['va_permata', 0.04]];
const KASIR_METHODS = [['cash', 0.38], ['edc', 0.3], ['qris', 0.27], ['transfer', 0.05]];
const METHOD_LABEL = {
  qris: 'QRIS', va_bca: 'VA BCA', va_bni: 'VA BNI', va_bri: 'VA BRI', va_mandiri: 'VA Mandiri', va_permata: 'VA Permata',
  cash: 'Tunai', edc: 'EDC', transfer: 'Transfer bank',
};
const VA_BANK = { va_bca: 'bca', va_bni: 'bni', va_bri: 'bri', va_mandiri: 'mandiri', va_permata: 'permata' };
const TABLES = ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'C1', 'C2', 'Teras 1', 'Teras 2'];
const FNB_NOTES = [null, null, null, 'Tidak pedas', 'Es batu dipisah', 'Gula sedikit', 'Tanpa bawang', 'Antar setelah main'];
const MONTHLY_EXPENSES = [
  ['6-1100', 62000000, 'Gaji & tunjangan staf', '25'],
  ['6-1300', 45000000, 'Sewa tempat', '05'],
  ['6-1200', 14500000, 'Listrik, air & internet', '05'],
  ['6-1400', 6000000, 'Pemeliharaan lapangan & kaca', '05'],
  ['6-1600', 4500000, 'Iklan media sosial', '05'],
  ['6-1700', 1200000, 'Biaya payment gateway', '05'],
];

// ------------------------------------------------------------------ helpers
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
/** PRNG deterministik (mulberry32) supaya isi contoh sama di setiap server untuk tanggal yang sama. */
function rng(seed) {
  let a = hashSeed(seed);
  const r = () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  r.int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  r.pick = (arr) => arr[Math.floor(r() * arr.length)];
  r.weighted = (pairs) => { let x = r(); for (const [v, w] of pairs) { if ((x -= w) < 0) return v; } return pairs[pairs.length - 1][0]; };
  return r;
}
const pad = (n) => String(n).padStart(2, '0');
/** Tanggal + jam WIB → teks UTC seperti datetime('now') SQLite. */
function utc(date, hour, minute = 0) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hour - 7, minute)).toISOString().slice(0, 19).replace('T', ' ');
}
const sqlTime = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const ms = (s) => Date.parse(`${s.replace(' ', 'T')}Z`);
const addMin = (s, n) => sqlTime(ms(s) + n * 60000);
const minStr = (a, b) => (a < b ? a : b);
const monthOf = (d) => d.slice(0, 7);
function shiftMonth(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
function lastDay(ym) { return addDays(`${shiftMonth(ym, 1)}-01`, -1); }
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function rndCode(n = 5) { let s = ''; for (const b of crypto.randomBytes(n)) s += ALPHA[b % ALPHA.length]; return s; }
const token = () => crypto.randomBytes(12).toString('base64url');
const rupiah = (n) => `Rp${Number(n).toLocaleString('id-ID')}`;

function createDemo(db, svc, bo) {
  const I = svc._internal;
  db.exec(`CREATE TABLE IF NOT EXISTS demo_refs (ref_type TEXT NOT NULL, ref_id INTEGER NOT NULL, PRIMARY KEY (ref_type, ref_id))`);
  const mark = db.prepare('INSERT OR IGNORE INTO demo_refs (ref_type, ref_id) VALUES (?, ?)');

  const q = {
    courtBusy: db.prepare(`SELECT 1 FROM bookings WHERE court_id = ? AND date = ? AND status IN ('pending','paid','completed')
      AND start_hour < ? AND end_hour > ? LIMIT 1`),
    coachBusy: db.prepare(`SELECT 1 FROM bookings WHERE coach_id = ? AND date = ? AND status IN ('pending','paid','completed')
      AND start_hour < ? AND end_hour > ? LIMIT 1`),
    block: db.prepare(`SELECT 1 FROM court_blocks WHERE (court_id = ? OR (court_id IS NULL AND branch_id = ?)) AND date = ?
      AND start_hour < ? AND end_hour > ? LIMIT 1`),
    insOrder: db.prepare(`INSERT INTO orders (code, access_token, customer_name, customer_phone, customer_email, total_amount,
      status, payment_method, note, created_at, paid_at, cancelled_at, source, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    insBooking: db.prepare(`INSERT INTO bookings (code, branch_id, court_id, coach_id, date, start_hour, end_hour, customer_name,
      customer_phone, customer_email, players, notes, court_amount, coach_amount, equipment_amount, total_amount, status,
      payment_method, created_at, paid_at, cancelled_at, order_id, ticket_token, reschedule_count, rescheduled_at,
      checked_in_at, reminder_sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    insEq: db.prepare('INSERT INTO booking_equipment (booking_id, equipment_id, qty, unit_price, subtotal) VALUES (?,?,?,?,?)'),
    insPay: db.prepare(`INSERT INTO payments (ref_type, ref_id, provider, method, external_id, amount, status, qr_string,
      va_number, bank, biller_code, provider_ref, expires_at, created_at, paid_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    insEvent: db.prepare('INSERT INTO booking_events (booking_id, action, detail, created_at) VALUES (?,?,?,?)'),
    insNotif: db.prepare(`INSERT INTO notifications (event, ref_code, to_phone, body, provider, status, attempts, created_at, sent_at)
      VALUES (?,?,?,?,'log','logged',0,?,?)`),
    insAudit: db.prepare('INSERT INTO audit_log (user_id, username, branch_id, action, entity, detail, created_at) VALUES (?,?,?,?,?,?,?)'),
    insRefund: db.prepare(`INSERT INTO refunds (ref_type, ref_id, ref_code, branch_id, amount, method, note, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`),
    insFnb: db.prepare(`INSERT INTO fnb_orders (code, branch_id, restaurant_id, booking_id, court_id, service_type, table_no,
      order_date, serve_hour, customer_name, customer_phone, notes, subtotal, service_charge, tax, total, status,
      payment_status, payment_method, paid_at, created_at, updated_at, cancelled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    insFnbItem: db.prepare(`INSERT INTO fnb_order_items (order_id, menu_item_id, name, qty, unit_price, subtotal) VALUES (?,?,?,?,?,?)`),
    insBlock: db.prepare(`INSERT INTO court_blocks (branch_id, court_id, date, start_hour, end_hour, kind, reason, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`),
  };

  let cfg = null; // data master yang dibaca sekali per pengisian
  function loadMaster() {
    const branches = db.prepare('SELECT * FROM branches ORDER BY id').all();
    cfg = {
      branches,
      courts: new Map(branches.map((b) => [b.id, db.prepare('SELECT * FROM courts WHERE branch_id = ? AND is_active = 1 ORDER BY id').all(b.id)])),
      coaches: new Map(branches.map((b) => [b.id, db.prepare('SELECT * FROM coaches WHERE branch_id = ? AND is_active = 1 ORDER BY id').all(b.id)])),
      equipment: new Map(branches.map((b) => [b.id, db.prepare('SELECT * FROM equipment WHERE branch_id = ? ORDER BY id').all(b.id)])),
      resto: new Map(branches.map((b) => [b.id, db.prepare('SELECT * FROM restaurants WHERE branch_id = ?').get(b.id)])),
      menu: new Map(branches.map((b) => {
        const r = db.prepare('SELECT id FROM restaurants WHERE branch_id = ?').get(b.id);
        return [b.id, r ? db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? AND is_available = 1 ORDER BY id').all(r.id) : []];
      })),
      staff: new Map(branches.map((b) => {
        const pick = (role) => db.prepare('SELECT * FROM staff_users WHERE role = ? AND branch_id = ? AND is_active = 1 ORDER BY id LIMIT 1').get(role, b.id);
        const owner = db.prepare("SELECT * FROM staff_users WHERE role = 'owner' ORDER BY id LIMIT 1").get();
        const finance = db.prepare("SELECT * FROM staff_users WHERE role = 'finance' AND is_active = 1 ORDER BY id LIMIT 1").get() || owner;
        const manager = pick('manager') || owner;
        return [b.id, { kasir: pick('kasir') || manager, manager, finance, owner }];
      })),
    };
  }

  const customers = [];
  for (let i = 0; i < 120; i++) {
    const r = rng(`cust${i}`);
    const name = `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / 2 + r() * 7) % LAST.length]}`;
    customers.push({ name, phone: `0800${String(1000000 + ((i * 7919 + 4243) % 8999999))}`, email: i % 4 === 0 ? `${name.split(' ')[0].toLowerCase()}${i}@contoh.id` : null });
  }

  function audit(user, branchId, action, entity, detail, at) {
    if (!user) return;
    q.insAudit.run(user.id, user.username, branchId, action, entity, detail, at);
  }
  function notify(event, phone, code, body, at) {
    if (!phone || phone === '-') return;
    q.insNotif.run(event, code, phone, body, at, at);
  }

  function slotFree(court, date, start, end) {
    return !q.courtBusy.get(court.id, date, end, start) && !q.block.get(court.id, court.branch_id, date, end, start);
  }

  function equipmentLines(r, branchId) {
    const eq = cfg.equipment.get(branchId) || [];
    if (!eq.length || r() > 0.35) return [];
    const lines = [];
    const racket = eq.find((e) => e.category === 'Raket' && r() < 0.75) || eq[0];
    lines.push({ e: racket, qty: r.int(1, 4) });
    if (r() < 0.5) {
      const ball = eq.find((e) => e.category === 'Bola');
      if (ball && ball.id !== racket.id) lines.push({ e: ball, qty: 1 });
    }
    if (r() < 0.2) {
      const other = r.pick(eq);
      if (!lines.some((l) => l.e.id === other.id)) lines.push({ e: other, qty: r.int(1, 2) });
    }
    return lines;
  }

  function pickCoach(r, branchId, date, start, end) {
    if (r() > 0.18) return null;
    const dow = dayOfWeek(date);
    const list = (cfg.coaches.get(branchId) || []).filter((c) => c.work_days.split(',').map(Number).includes(dow)
      && start >= c.work_start && end <= c.work_end && !q.coachBusy.get(c.id, date, end, start));
    return list.length ? r.pick(list) : null;
  }

  /**
   * Satu pesanan (order) berisi satu/lebih slot. status: paid | expired | cancelled | refund.
   * Waktu dalam teks UTC. Mengembalikan baris booking yang dibuat.
   */
  function createOrder({ r, branch, items, customer, status, method, createdAt, paidAt, cancelledAt, source = 'online', user = null, now, checkinAll = false }) {
    const orderCode = `OR${createdAt.slice(2, 10).replace(/-/g, '')}${rndCode()}`;
    let total = 0;
    const priced = items.map((it) => {
      const courtAmount = I.courtPrice(it.court, it.date, it.start, it.end);
      const coachAmount = it.coach ? it.coach.price_per_hour * (it.end - it.start) : 0;
      const eqAmount = it.eq.reduce((s, l) => s + l.e.price_per_session * l.qty, 0);
      total += courtAmount + coachAmount + eqAmount;
      return { ...it, courtAmount, coachAmount, eqAmount };
    });
    const paid = status === 'paid' || status === 'refund';
    const orderStatus = status === 'refund' ? 'paid' : status;
    const orderId = Number(q.insOrder.run(orderCode, token(), customer.name, customer.phone, customer.email, total, orderStatus,
      paid ? method : null, null, createdAt, paid ? paidAt : null, status === 'cancelled' ? cancelledAt : null, source,
      user ? user.id : null).lastInsertRowid);
    mark.run('order', orderId);
    // Tagihan payment gateway / pembayaran kasir
    const isVa = Boolean(VA_BANK[method]);
    const payStatus = paid ? 'paid' : (status === 'cancelled' ? 'cancelled' : 'expired');
    if (method) {
      q.insPay.run('order', orderId, source === 'walkin' ? 'manual' : 'simulation', method, `${orderCode}-${source === 'walkin' ? 'K1' : '1'}`, total, payStatus,
        method === 'qris' && source !== 'walkin' ? `00020101021226${orderCode}5303360540${total}` : null,
        isVa ? `${{ bca: '70012', bni: '988', bri: '26215', permata: '8558', mandiri: '' }[VA_BANK[method]]}${String(hashSeed(orderCode)).slice(0, 8)}` : null,
        isVa ? VA_BANK[method] : null, method === 'va_mandiri' ? '70012' : null, `SIM-${orderCode}`,
        addMin(createdAt, 30), createdAt, paid ? paidAt : null);
    }
    const rows = [];
    for (const it of priced) {
      const bStatus = status === 'refund' ? 'cancelled' : (status === 'paid' ? 'paid' : status);
      const code = `SP${it.date.slice(2).replace(/-/g, '')}${rndCode()}`;
      const checkedIn = checkinAll && paid ? paidAt : null;
      const id = Number(q.insBooking.run(code, branch.id, it.court.id, it.coach ? it.coach.id : null, it.date, it.start, it.end,
        customer.name, customer.phone, customer.email, r.pick([2, 4, 4, 4, 4, 3, 6]), it.notes || null,
        it.courtAmount, it.coachAmount, it.eqAmount, it.courtAmount + it.coachAmount + it.eqAmount, bStatus,
        paid ? method : null, createdAt, paid ? paidAt : null, status === 'refund' || status === 'cancelled' ? cancelledAt : null,
        orderId, token(), it.reschedule ? 1 : 0, it.reschedule ? it.reschedule.at : null, checkedIn,
        paid ? paidAt : null).lastInsertRowid);
      mark.run('booking', id);
      for (const l of it.eq) q.insEq.run(id, l.e.id, l.qty, l.e.price_per_session, l.e.price_per_session * l.qty);
      if (paid) q.insEvent.run(id, 'paid', `${METHOD_LABEL[method] || method} · ${orderCode}-${source === 'walkin' ? 'K1' : '1'}`, paidAt);
      if (it.reschedule) q.insEvent.run(id, 'rescheduled', it.reschedule.detail, it.reschedule.at);
      if (status === 'refund') q.insEvent.run(id, 'cancelled', `Dibatalkan ${it.cancelBy || 'manajer'}: ${it.cancelReason}`, cancelledAt);
      if (checkedIn) q.insEvent.run(id, 'checkin', 'Check-in di kasir', checkedIn);
      rows.push({ id, code, ...it, total: it.courtAmount + it.coachAmount + it.eqAmount });
    }
    // Kotak keluar WhatsApp (hanya 3 hari terakhir supaya tidak menumpuk)
    if (ms(createdAt) > ms(now) - 3 * 86400000 && customer.phone !== '-') {
      const slots = rows.map((b) => `• ${b.code} — ${branch.name} · ${b.court.name} · ${b.date} ${pad(b.start)}.00–${pad(b.end)}.00`).join('\n');
      if (source === 'online') {
        notify('order_created', customer.phone, orderCode, `Halo ${customer.name}, pesanan *${orderCode}* sudah kami terima.\n${slots}\nTotal ${rupiah(total)}. Selesaikan pembayaran dalam 30 menit.`, createdAt);
      }
      if (paid) notify('order_paid', customer.phone, orderCode, `Pembayaran pesanan *${orderCode}* ${rupiah(total)} berhasil ✅\n${slots}\nE-tiket dikirim terpisah per slot.`, paidAt);
      if (status === 'expired') notify('order_cancelled', customer.phone, orderCode, `Pesanan *${orderCode}* dibatalkan otomatis karena belum dibayar dalam 30 menit.`, addMin(createdAt, 30));
      if (status === 'refund') notify('booking_cancelled', customer.phone, orderCode, `Booking pada pesanan *${orderCode}* dibatalkan. Dana ${rupiah(total)} akan dikembalikan.`, cancelledAt);
      for (const b of rows.filter((x) => x.reschedule)) {
        notify('booking_rescheduled', customer.phone, b.code, `Jadwal booking *${b.code}* berhasil diubah ✅\n${b.reschedule.detail}`, b.reschedule.at);
      }
    }
    return { orderId, orderCode, total, rows };
  }

  // ----------------------------------------------------- booking online per hari
  function genDay(date, now, history) {
    const nowStr = sqlTime(now.getTime());
    for (const branch of cfg.branches) {
      if (I.dayStatus(branch.id, date).closed) continue;
      const r = rng(`online|${date}|${branch.slug}`);
      const dow = dayOfWeek(date);
      const weekend = dow === 0 || dow === 6;
      const specs = [];
      for (const court of cfg.courts.get(branch.id) || []) {
        let h = branch.open_hour;
        while (h < branch.close_hour) {
          const peak = I.isPeak(date, h, branch);
          const p = peak ? (weekend ? 0.5 : 0.46) : (h < 9 ? 0.2 : 0.1);
          const dur = r() < 0.08 ? 3 : (r() < 0.6 ? 2 : 1);
          if (h + dur <= branch.close_hour && r() < p && slotFree(court, date, h, h + dur)) {
            specs.push({ court, date, start: h, end: h + dur });
            h += dur;
          } else h += 1;
        }
      }
      // Gabungkan sebagian slot menjadi satu keranjang (multi-slot) milik pelanggan yang sama.
      const orders = [];
      for (const s of specs.sort((a, b) => a.start - b.start || a.court.id - b.court.id)) {
        const last = orders[orders.length - 1];
        if (last && last.items.length < 3 && r() < 0.16) last.items.push(s);
        else orders.push({ items: [s] });
      }
      for (const o of orders) {
        const customer = r.pick(customers);
        const first = o.items[0];
        const startAt = utc(date, first.start);
        let createdAt;
        if (history) {
          const lead = r() < 0.3 ? r.int(30, 600) : r.int(600, 9 * 1440);
          createdAt = minStr(addMin(startAt, -lead), addMin(nowStr, -r.int(5, 240)));
        } else createdAt = addMin(nowStr, -r.int(2, 180));
        if (createdAt >= startAt) createdAt = addMin(startAt, -r.int(20, 60));
        const method = r.weighted(ONLINE_METHODS);
        const paidAt = addMin(createdAt, r.int(1, 18));
        const roll = r();
        let status = 'paid';
        if (roll < 0.07) status = 'expired';
        else if (roll < 0.1) status = 'cancelled';
        else if (roll < 0.125) status = 'refund';
        // Status gagal hanya kalau waktunya sudah lewat; kalau belum, biarkan lunas.
        let cancelledAt = status === 'cancelled' ? addMin(createdAt, r.int(3, 20)) : null;
        if (status === 'refund') {
          cancelledAt = addMin(paidAt, r.int(60, 3 * 1440));
          if (cancelledAt >= startAt || cancelledAt > nowStr) status = 'paid';
        }
        if ((status === 'expired' && addMin(createdAt, 30) > nowStr) || (status === 'cancelled' && cancelledAt > nowStr)) status = 'paid';
        if (paidAt > nowStr && status === 'paid') continue;
        const items = o.items.map((s) => {
          const coach = status === 'paid' || status === 'refund' ? pickCoach(r, branch.id, date, s.start, s.end) : null;
          const it = { ...s, coach, eq: equipmentLines(r, branch.id), notes: r() < 0.1 ? r.pick(['Main ganda campuran', 'Mohon bola baru', 'Ulang tahun teman', 'Latihan tim kantor']) : null };
          if (status === 'paid' && r() < 0.06) {
            const at = minStr(addMin(paidAt, r.int(60, 2 * 1440)), addMin(startAt, -13 * 60));
            if (at > paidAt && at <= nowStr) {
              const fromDate = addDays(date, r() < 0.5 ? -1 : 1);
              it.reschedule = { at, detail: `Sebelumnya: ${fromDate} ${pad(s.start)}.00–${pad(s.end)}.00 · Menjadi: ${date} ${pad(s.start)}.00–${pad(s.end)}.00 (oleh pelanggan)` };
            }
          }
          if (status === 'refund') { it.cancelReason = r.pick(['Pelanggan sakit', 'Hujan deras / akses jalan', 'Bentrok acara kantor', 'Salah pilih cabang']); it.cancelBy = cfg.staff.get(branch.id).manager.name; }
          return it;
        });
        const res = createOrder({ r, branch, items, customer, status, method, createdAt, paidAt, cancelledAt, now: nowStr });
        if (status === 'refund') {
          const st = cfg.staff.get(branch.id);
          audit(st.manager, branch.id, 'transaction.cancel', res.orderCode, items[0].cancelReason, cancelledAt);
          const refundAt = addMin(cancelledAt, r.int(60, 1440));
          // Refund 2 hari terakhir dibiarkan "perlu refund" supaya filter refund punya isi.
          if (refundAt <= addMin(nowStr, -2 * 1440)) {
            for (const b of res.rows) {
              const rid = Number(q.insRefund.run('booking', b.id, b.code, branch.id, b.total, 'transfer', `${items[0].cancelReason} ${DEMO_TAG}`, st.finance.id, refundAt).lastInsertRowid);
              mark.run('refund', rid);
            }
            audit(st.finance, branch.id, 'refund', res.orderCode, `Transfer bank ${res.total}`, refundAt);
          }
        }
      }
    }
  }

  // ------------------------------------------------------- per jam (sudah lewat)
  function walkins(date, hour, nowStr, branch, r) {
    const st = cfg.staff.get(branch.id);
    const peak = I.isPeak(date, hour, branch);
    for (const court of cfg.courts.get(branch.id) || []) {
      if (r() > (peak ? 0.2 : 0.06)) continue;
      const dur = r() < 0.55 ? 1 : 2;
      if (hour + dur > branch.close_hour || !slotFree(court, date, hour, hour + dur)) continue;
      const createdAt = utc(date, hour, r.int(0, 8));
      if (createdAt > nowStr) continue;
      const base = r.pick(customers);
      const customer = r() < 0.45 ? { name: `${r.pick(FIRST)} (walk-in)`, phone: '-', email: null } : { ...base, email: null };
      const method = r.weighted(KASIR_METHODS);
      const item = { court, date, start: hour, end: hour + dur, coach: null, eq: equipmentLines(r, branch.id) };
      item.coach = pickCoach(r, branch.id, date, hour, hour + dur);
      const res = createOrder({ r, branch, items: [item], customer, status: 'paid', method, createdAt, paidAt: createdAt,
        source: 'walkin', user: st.kasir, now: nowStr, checkinAll: true });
      audit(st.kasir, branch.id, 'walkin', res.orderCode, `1 slot · ${res.total} · ${METHOD_LABEL[method]}`, createdAt);
    }
  }

  function checkins(date, hour, nowStr, branch, r, recent) {
    const st = cfg.staff.get(branch.id);
    const rows = db.prepare(`SELECT b.id, b.code FROM bookings b JOIN demo_refs d ON d.ref_type = 'booking' AND d.ref_id = b.id
      WHERE b.branch_id = ? AND b.date = ? AND b.start_hour = ? AND b.status = 'paid' AND b.checked_in_at IS NULL`).all(branch.id, date, hour);
    for (const b of rows) {
      if (r() < 0.05) continue; // tidak datang (no-show)
      const at = utc(date, hour, -r.int(3, 25));
      if (at > nowStr) continue;
      db.prepare('UPDATE bookings SET checked_in_at = ? WHERE id = ?').run(at, b.id);
      q.insEvent.run(b.id, 'checkin', `Check-in oleh ${st.kasir.name}`, at);
      if (recent) audit(st.kasir, branch.id, 'checkin', b.code, null, at);
    }
    if (recent) {
      // Pengingat WhatsApp ±3 jam sebelum main.
      const soon = db.prepare(`SELECT b.code, b.customer_name, b.customer_phone, b.start_hour, b.end_hour, c.name AS court
        FROM bookings b JOIN demo_refs d ON d.ref_type = 'booking' AND d.ref_id = b.id JOIN courts c ON c.id = b.court_id
        WHERE b.branch_id = ? AND b.date = ? AND b.start_hour = ? AND b.status = 'paid'`).all(branch.id, date, hour + 3);
      for (const b of soon) {
        notify('reminder', b.customer_phone, b.code, `⏰ Pengingat main padel: *${branch.name} · ${b.court} · ${pad(b.start_hour)}.00–${pad(b.end_hour)}.00*.\nDatang 15 menit lebih awal ya.`, utc(date, hour, 1));
      }
    }
  }

  function fnbOrders(date, hour, nowStr, branch, r) {
    const resto = cfg.resto.get(branch.id);
    const menu = cfg.menu.get(branch.id) || [];
    if (!resto || !menu.length || hour < resto.open_hour || hour >= resto.close_hour) return;
    const dow = dayOfWeek(date);
    const lunch = hour >= 11 && hour <= 13;
    const evening = hour >= 17 && hour <= 21;
    let lam = lunch ? 1.6 : evening ? 1.9 : 0.6;
    if (dow === 0 || dow === 6) lam *= 1.3;
    let k = 0;
    for (let i = 0; i < 4; i++) if (r() < lam / 4) k++;
    const playing = db.prepare(`SELECT id, court_id, customer_name, customer_phone FROM bookings
      WHERE branch_id = ? AND date = ? AND start_hour <= ? AND end_hour > ? AND status IN ('paid','completed') AND court_id IS NOT NULL`).all(branch.id, date, hour, hour);
    for (let i = 0; i < k; i++) {
      const createdAt = utc(date, hour, r.int(0, 59));
      if (createdAt > nowStr) continue;
      let service = r.weighted([['dine_in', 0.55], ['court', 0.25], ['takeaway', 0.2]]);
      const bk = service === 'court' && playing.length ? r.pick(playing) : null;
      if (service === 'court' && !bk) service = 'dine_in';
      const cust = bk ? { name: bk.customer_name, phone: bk.customer_phone } : (() => { const c = r.pick(customers); return { name: c.name, phone: c.phone }; })();
      const drinks = menu.filter((m) => /minum|kopi|jus|teh|drink|es/i.test(`${m.category} ${m.name}`));
      const picks = new Map();
      const n = r.int(1, 4);
      for (let j = 0; j < n; j++) { const m = j === 0 && drinks.length && r() < 0.7 ? r.pick(drinks) : r.pick(menu); picks.set(m.id, { m, qty: (picks.get(m.id)?.qty || 0) + r.int(1, 2) }); }
      const lines = [...picks.values()];
      const subtotal = lines.reduce((s, l) => s + l.m.price * l.qty, 0);
      const svcCharge = Math.round(subtotal * 0.05);
      const tax = Math.round((subtotal + svcCharge) * 0.1);
      const code = `FB${date.slice(2).replace(/-/g, '')}${rndCode()}`;
      const cancel = r() < 0.035;
      const id = Number(q.insFnb.run(code, branch.id, resto.id, bk ? bk.id : null, bk ? bk.court_id : null, service,
        service === 'dine_in' ? r.pick(TABLES) : null, date, service === 'takeaway' ? null : hour, cust.name, cust.phone,
        r.pick(FNB_NOTES), subtotal, svcCharge, tax, subtotal + svcCharge + tax, cancel ? 'cancelled' : 'received', 'unpaid',
        null, null, createdAt, createdAt, cancel ? addMin(createdAt, r.int(2, 9)) : null).lastInsertRowid);
      mark.run('fnb', id);
      for (const l of lines) q.insFnbItem.run(id, l.m.id, l.m.name, l.qty, l.m.price, l.m.price * l.qty);
    }
  }

  /** Status dapur & pembayaran F&B contoh mengikuti umur pesanan. */
  function progressFnb(nowStr) {
    const rows = db.prepare(`SELECT o.id, o.created_at, o.status, o.payment_status, o.payment_method, o.service_type FROM fnb_orders o
      JOIN demo_refs d ON d.ref_type = 'fnb' AND d.ref_id = o.id
      WHERE o.status <> 'cancelled' AND (o.status <> 'served' OR o.payment_status = 'unpaid')`).all();
    const upd = db.prepare('UPDATE fnb_orders SET status = ?, payment_status = ?, payment_method = ?, paid_at = ?, updated_at = ? WHERE id = ?');
    for (const o of rows) {
      const age = (ms(nowStr) - ms(o.created_at)) / 60000;
      const r = rng(`fnbp|${o.id}`);
      const status = age < 6 ? 'received' : age < 18 ? 'preparing' : age < 30 ? 'ready' : 'served';
      // Antar-ke-lapangan & bawa pulang dibayar di depan; makan di tempat dibayar setelah makan.
      const payAfter = o.service_type === 'dine_in' ? 45 + r.int(0, 40) : r.int(1, 4);
      const paid = age >= payAfter;
      const paidAt = paid ? addMin(o.created_at, payAfter) : null;
      const updatedAt = addMin(o.created_at, Math.min(age, status === 'served' ? 30 : age));
      const method = o.service_type === 'dine_in' ? r.weighted(KASIR_METHODS) : r.weighted([['qris', 0.6], ['cash', 0.25], ['va_bca', 0.15]]);
      if (status !== o.status || (paid ? 'paid' : 'unpaid') !== o.payment_status) {
        upd.run(status, paid ? 'paid' : 'unpaid', paid ? (o.payment_method || method) : null, paidAt, updatedAt, o.id);
      }
    }
  }

  function completeDay(date) {
    // Booking yang sudah check-in kemarin ditandai selesai (sebagian dibiarkan "lunas" seperti operasional nyata).
    db.prepare(`UPDATE bookings SET status = 'completed' WHERE date = ? AND status = 'paid' AND checked_in_at IS NOT NULL
      AND id % 6 <> 0 AND id IN (SELECT ref_id FROM demo_refs WHERE ref_type = 'booking')`).run(date);
  }

  function tick(date, hour, nowStr, recent) {
    if (hour === 0) completeDay(addDays(date, -1));
    for (const branch of cfg.branches) {
      if (I.dayStatus(branch.id, date).closed) continue;
      const r = rng(`tick|${date}|${hour}|${branch.slug}`);
      if (hour >= branch.open_hour && hour < branch.close_hour) {
        checkins(date, hour, nowStr, branch, r, recent);
        walkins(date, hour, nowStr, branch, r);
      }
      fnbOrders(date, hour, nowStr, branch, r);
    }
  }

  // ------------------------------------------------- kalender & blokir contoh
  function genBlocks(date) {
    const dow = dayOfWeek(date);
    for (const branch of cfg.branches) {
      const courts = cfg.courts.get(branch.id) || [];
      if (!courts.length) continue;
      const st = cfg.staff.get(branch.id);
      const createdAt = utc(addDays(date, -5), 10, 15);
      // Maintenance rutin tiap Selasa pagi, bergiliran per lapangan.
      if (dow === 2) {
        const week = Math.floor(Date.parse(`${date}T00:00:00Z`) / (7 * 86400000));
        const court = courts[week % courts.length];
        if (slotFree(court, date, branch.open_hour, branch.open_hour + 2)) {
          const id = Number(q.insBlock.run(branch.id, court.id, date, branch.open_hour, branch.open_hour + 2, 'maintenance',
            'Perawatan rutin rumput & kaca', st.manager.id, createdAt).lastInsertRowid);
          mark.run('block', id);
          audit(st.manager, branch.id, 'block.create', `${court.name} ${date}`, `maintenance ${pad(branch.open_hour)}–${pad(branch.open_hour + 2)}`, createdAt);
        }
      }
      // Turnamen komunitas Sabtu malam kedua tiap bulan (PIK & Kemang bergantian).
      const nth = Math.ceil(Number(date.slice(8)) / 7);
      if (dow === 6 && nth === 2 && branch.slug === (Number(date.slice(5, 7)) % 2 ? 'pik' : 'kemang')) {
        const court = courts[0];
        if (slotFree(court, date, 18, 22)) {
          const id = Number(q.insBlock.run(branch.id, court.id, date, 18, 22, 'event', 'Turnamen komunitas SiPadel Cup', st.manager.id, createdAt).lastInsertRowid);
          mark.run('block', id);
          audit(st.manager, branch.id, 'block.create', `${court.name} ${date}`, 'event 18–22', createdAt);
        }
      }
    }
  }

  function setupOnce(from, today) {
    // Satu hari tutup di masa lalu (Dago) untuk contoh kalender & perhitungan okupansi.
    const dago = cfg.branches.find((b) => b.slug === 'dago');
    for (let i = 10; dago && addDays(today, -i) >= from; i++) {
      const closed = addDays(today, -i);
      const busy = db.prepare(`SELECT 1 FROM bookings WHERE branch_id = ? AND date = ? AND status IN ('pending','paid','completed')
        UNION SELECT 1 FROM calendar_days WHERE date = ?`).get(dago.id, closed, closed);
      if (busy) continue;
      db.prepare('INSERT INTO calendar_days (branch_id, date, kind, note, created_at) VALUES (?,?,?,?,?)')
        .run(dago.id, closed, 'closed', 'Perbaikan atap & lampu lapangan (contoh)', utc(addDays(closed, -7), 9));
      break;
    }
    // Booking & pesanan F&B contoh versi lama (kode ...D0001) ikut diperlakukan sebagai data contoh.
    for (const b of db.prepare('SELECT id, code FROM bookings').all()) if (/^SP\d{6}D\d{4}$/.test(b.code)) mark.run('booking', b.id);
    for (const o of db.prepare('SELECT id, code FROM fnb_orders').all()) if (/^FB\d{6}D\d{4}$/.test(o.code)) mark.run('fnb', o.id);
    // Contoh perubahan master tarif & menu di jejak audit.
    for (const branch of cfg.branches) {
      const st = cfg.staff.get(branch.id);
      audit(st.owner, branch.id, 'branch.tariff', branch.slug, `Jam ramai mulai ${pad(branch.peak_start_hour ?? 17)}.00, akhir pekan tarif ramai`, utc(from, 9, 5));
      audit(st.manager, branch.id, 'equipment.update', 'Raket Padel Premium', 'Stok ditambah', utc(addDays(from, 3), 14, 20));
    }
  }

  // ---------------------------------------------------- akuntansi bulanan
  function monthlyBooks(from, today) {
    const acc = bo.accounting;
    acc.sync();
    transaction(db, () => monthlyBooksTx(acc, from, today));
  }
  function monthlyBooksTx(acc, from, today) {
    const fromMonth = monthOf(from);
    const cur = monthOf(today);
    const exists = (branchId, memo) => db.prepare("SELECT 1 FROM journal_entries WHERE branch_id = ? AND source_type = 'demo' AND memo = ?").get(branchId, memo);
    const credit = (branchId, account, m) => db.prepare(`SELECT COALESCE(SUM(l.credit - l.debit), 0) v FROM journal_lines l
      JOIN journal_entries j ON j.id = l.entry_id WHERE j.branch_id = ? AND l.account_code = ? AND substr(j.date,1,7) = ?
      AND j.source_type IN ('booking','fnb')`).get(branchId, account, m).v;
    const r1000 = (n) => Math.round(n / 1000) * 1000;
    // Ringkasan penjualan contoh diganti transaksi sungguhan untuk bulan yang sudah terisi.
    const del = db.prepare(`DELETE FROM journal_entries WHERE source_type = 'demo' AND (memo = ? OR memo = ? OR memo = ?)`);
    for (let m = fromMonth; m <= cur; m = shiftMonth(m, 1)) {
      del.run(`Ringkasan penjualan ${m} ${DEMO_TAG}`, `Bagi hasil pelatih ${m} ${DEMO_TAG}`, `HPP F&B ${m} ${DEMO_TAG}`);
    }
    for (const b of cfg.branches) {
      const k = 1 + (b.id - 1) * 0.15;
      const r = (n) => r1000(n * k);
      for (let m = shiftMonth(fromMonth, -1); m <= cur; m = shiftMonth(m, 1)) {
        for (const [account, amount, label, day] of MONTHLY_EXPENSES) {
          const date = `${m}-${day}`;
          const memo = `${label} ${m} ${DEMO_TAG}`;
          if (date > today || exists(b.id, memo)) continue;
          acc.post({ branchId: b.id, date, sourceType: 'demo', memo, lines: [{ account, debit: r(amount) }, { account: '1-1200', credit: r(amount) }] });
        }
        const buy = `Pembelian bahan F&B ${m} ${DEMO_TAG}`;
        if (`${m}-05` <= today && !exists(b.id, buy)) {
          acc.post({ branchId: b.id, date: `${m}-05`, sourceType: 'demo', memo: buy, lines: [{ account: '1-1300', debit: r(14000000) }, { account: '1-1200', credit: r(14000000) }] });
        }
        const dep = `Penyusutan ${m} ${DEMO_TAG}`;
        if (`${m}-28` <= today && !exists(b.id, dep)) {
          acc.post({ branchId: b.id, date: `${m}-28`, sourceType: 'demo', memo: dep, lines: [{ account: '6-1500', debit: r(17500000) }, { account: '1-2900', credit: r(17500000) }] });
        }
        if (m < fromMonth || m >= cur) continue;
        // Bulan yang sudah tutup buku: HPP F&B (±32% penjualan) & bagi hasil pelatih (60%).
        const end = lastDay(m);
        const food = credit(b.id, '4-2100', m);
        if (food > 0) acc.post({ branchId: b.id, date: end, sourceType: 'demo', memo: `HPP F&B ${m} ${DEMO_TAG}`, lines: [{ account: '5-1100', debit: r1000(food * 0.32) }, { account: '1-1300', credit: r1000(food * 0.32) }] });
        const coach = credit(b.id, '4-1200', m);
        if (coach > 0) acc.post({ branchId: b.id, date: end, sourceType: 'demo', memo: `Bagi hasil pelatih ${m} ${DEMO_TAG}`, lines: [{ account: '5-1200', debit: r1000(coach * 0.6) }, { account: '1-1200', credit: r1000(coach * 0.6) }] });
      }
      // Setor PB1 (pajak restoran) bulan lalu setiap tanggal 10.
      for (let m = shiftMonth(fromMonth, 1); m <= cur; m = shiftMonth(m, 1)) {
        const prev = shiftMonth(m, -1);
        const memo = `Setor PB1 ${prev} ${DEMO_TAG}`;
        if (`${m}-10` > today || exists(b.id, memo)) continue;
        const pb1 = credit(b.id, '2-1200', prev);
        if (pb1 > 0) acc.post({ branchId: b.id, date: `${m}-10`, sourceType: 'demo', memo, lines: [{ account: '2-1200', debit: pb1 }, { account: '1-1200', credit: pb1 }] });
      }
    }
  }

  /** Pesanan menunggu pembayaran (selalu ada 1 per cabang supaya status "pending" terlihat). */
  function pendingOrders(now, today) {
    const nowStr = sqlTime(now.getTime());
    for (const branch of cfg.branches) {
      const has = db.prepare(`SELECT 1 FROM orders o JOIN demo_refs d ON d.ref_type = 'order' AND d.ref_id = o.id
        JOIN bookings b ON b.order_id = o.id WHERE o.status = 'pending' AND b.branch_id = ? AND o.created_at > datetime(?, '-25 minutes') LIMIT 1`).get(branch.id, nowStr);
      if (has) continue;
      const r = rng(`pending|${nowStr.slice(0, 15)}|${branch.slug}`);
      const hourNow = nowParts(now).hour;
      for (let tries = 0; tries < 30; tries++) {
        // Utamakan slot nanti malam hari ini supaya terlihat di dashboard "menunggu pembayaran".
        const date = tries < 15 ? today : addDays(today, r.int(1, 4));
        const court = r.pick(cfg.courts.get(branch.id) || []);
        const lo = Math.max(branch.open_hour, date === today ? hourNow + 2 : 16);
        if (lo > branch.close_hour - 2) continue;
        const start = r.int(lo, branch.close_hour - 2);
        if (!court || I.dayStatus(branch.id, date).closed || !slotFree(court, date, start, start + 2)) continue;
        const createdAt = addMin(nowStr, -r.int(1, 8));
        const res = createOrder({ r, branch, items: [{ court, date, start, end: start + 2, coach: null, eq: [] }], customer: r.pick(customers),
          status: 'pending', method: r.weighted(ONLINE_METHODS), createdAt, now: nowStr });
        db.prepare("UPDATE payments SET status = 'pending', expires_at = ? WHERE ref_type = 'order' AND ref_id = ?").run(addMin(createdAt, 30), res.orderId);
        break;
      }
    }
  }

  /** Pastikan tiap cabang punya satu booking batal yang dananya belum dikembalikan (antrian refund). */
  function ensureRefundDue(nowStr, today) {
    for (const branch of cfg.branches) {
      const due = db.prepare(`SELECT 1 FROM bookings b WHERE b.branch_id = ? AND b.status = 'cancelled' AND b.paid_at IS NOT NULL
        AND b.total_amount > (SELECT COALESCE(SUM(amount),0) FROM refunds r WHERE r.ref_type = 'booking' AND r.ref_id = b.id) LIMIT 1`).get(branch.id);
      if (due) continue;
      const o = db.prepare(`SELECT o.id, o.code FROM orders o JOIN demo_refs d ON d.ref_type = 'order' AND d.ref_id = o.id
        WHERE o.status = 'paid' AND o.source = 'online' AND NOT EXISTS (SELECT 1 FROM bookings x WHERE x.order_id = o.id
          AND (x.branch_id <> ? OR x.date < ? OR x.status <> 'paid')) ORDER BY o.id LIMIT 1`).get(branch.id, addDays(today, 2));
      if (!o) continue;
      const st = cfg.staff.get(branch.id);
      const why = 'Pelanggan berhalangan, minta refund';
      for (const b of db.prepare('SELECT id FROM bookings WHERE order_id = ?').all(o.id)) {
        db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = ? WHERE id = ?").run(nowStr, b.id);
        q.insEvent.run(b.id, 'cancelled', `Dibatalkan ${st.manager.name}: ${why}`, nowStr);
      }
      audit(st.manager, branch.id, 'transaction.cancel', o.code, why, nowStr);
    }
  }

  /**
   * Isi/lanjutkan data contoh sampai "sekarang". Aman dipanggil berulang (hanya menambah bagian yang belum ada).
   * Mengembalikan ringkasan jumlah baris yang ditambahkan.
   */
  function fill(now = new Date()) {
    const n = nowParts(now);
    const today = n.date;
    const nowStr = sqlTime(now.getTime());
    const saved = db.prepare('SELECT value FROM settings WHERE key = ?').get(STATE_KEY);
    const st = saved ? JSON.parse(saved.value) : { from: `${shiftMonth(monthOf(today), -1)}-01`, days: null, tick: null };
    const count = () => db.prepare('SELECT COUNT(*) n FROM demo_refs').get().n;
    const before = count();
    transaction(db, () => {
      loadMaster();
      if (!saved) setupOnce(st.from, today);
      // 1) Booking online & blokir per tanggal: dari awal sampai 14 hari ke depan.
      const lastDay_ = addDays(today, AHEAD_DAYS);
      for (let d = st.days ? addDays(st.days, 1) : st.from; d <= lastDay_; d = addDays(d, 1)) {
        genBlocks(d);
        genDay(d, now, d <= today || !saved);
        st.days = d;
      }
      // 2) Kejadian per jam yang sudah lewat: check-in, walk-in, restoran.
      let [d, h] = st.tick ? [st.tick.slice(0, 10), Number(st.tick.slice(11)) + 1] : [st.from, 0];
      const recentFrom = addDays(today, -3);
      while (d < today || (d === today && h <= n.hour)) {
        if (h > 23) { d = addDays(d, 1); h = 0; continue; }
        tick(d, h, nowStr, d >= recentFrom);
        st.tick = `${d} ${pad(h)}`;
        h += 1;
      }
      progressFnb(nowStr);
      pendingOrders(now, today);
      ensureRefundDue(nowStr, today);
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(STATE_KEY, JSON.stringify(st));
    });
    monthlyBooks(st.from, today);
    return { added: count() - before, from: st.from, until: st.days };
  }

  /** Jalankan fill() berkala (default 10 menit) supaya data hari ini terus "berjalan". */
  function startBackground(intervalMs = 10 * 60 * 1000) {
    const timer = setInterval(() => { try { fill(); } catch (err) { console.error('demo fill', err); } }, intervalMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  return { fill, startBackground };
}

module.exports = { createDemo };
