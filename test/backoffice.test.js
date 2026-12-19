'use strict';
/** Back office: hak akses peran, master lapangan & tarif, kalender, blokir, walk-in, transaksi & refund, laporan. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { nowParts, addDays, dayOfWeek } = require('../src/time');

let server;
let base;
let app;
const tok = {};

async function call(path, body, token, method) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'), headers, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}
const login = async (username, password) => {
  const r = await call('/admin/login', { username, password });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.token;
};
function nextDow(dow, from = nowParts().date) {
  let d = addDays(from, 1);
  while (dayOfWeek(d) !== dow) d = addDays(d, 1);
  return d;
}
const tue = nextDow(2);
const thu = nextDow(4);
const fri = nextDow(5);
const sat = nextDow(6);

before(async () => {
  app = createApp({ dbFile: ':memory:', demoBookings: false, background: false });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  tok.owner = await login('admin', 'admin123');
  tok.manager = await login('manager.kemang', 'demo1234');
  tok.kasir = await login('kasir.kemang', 'demo1234');
  tok.kasirPik = await login('kasir.pik', 'demo1234');
  tok.finance = await login('finance', 'demo1234');
});
after(() => server.close());

test('hak akses peran: menu & data dibatasi sesuai peran dan cabang', async () => {
  const me = await call('/admin/me', null, tok.kasir);
  assert.equal(me.data.user.role, 'kasir');
  assert.ok(me.data.perms.includes('walkin'));
  assert.ok(!me.data.perms.includes('finance.view'));

  // Login lama (password saja) tetap masuk sebagai owner.
  const legacy = await call('/admin/login', { password: 'admin123' });
  assert.equal(legacy.data.user.role, 'owner');
  assert.equal((await call('/admin/login', { username: 'kasir.kemang', password: 'salah' })).status, 401);

  // Kasir: tidak boleh laporan keuangan, master, pengguna.
  assert.equal((await call('/admin/finance/pnl', null, tok.kasir)).status, 403);
  assert.equal((await call('/admin/master?branch=kemang', null, tok.kasir)).status, 403);
  assert.equal((await call('/admin/users', null, tok.kasir)).status, 403);
  // Kasir cabang lain ditolak, data booking hanya cabangnya.
  assert.equal((await call('/admin/calendar/day?branch=pik', null, tok.kasir)).status, 403);
  const bk = await call('/admin/bookings', null, tok.kasir);
  assert.ok(bk.data.every((b) => b.branch_name === 'SiPadel Kemang'));
  // Finance: laporan ya, walk-in & master tidak.
  assert.equal((await call('/admin/finance/pnl', null, tok.finance)).status, 200);
  assert.equal((await call('/admin/walkin', { branch: 'kemang' }, tok.finance)).status, 403);
  // Manajer: semua kecuali pengguna; hanya cabangnya.
  assert.equal((await call('/admin/users', null, tok.manager)).status, 403);
  assert.equal((await call('/admin/master?branch=pik', null, tok.manager)).status, 403);
  // Tanpa token
  assert.equal((await call('/admin/summary')).status, 401);
});

test('pengguna: owner membuat akun kasir baru; aturan peran & owner terakhir dijaga', async () => {
  const bad = await call('/admin/users', { username: 'kasir.dago', name: 'Dedi', role: 'kasir', password: 'rahasia123' }, tok.owner);
  assert.equal(bad.status, 400); // kasir wajib cabang
  const u = await call('/admin/users', { username: 'kasir.dago', name: 'Dedi', role: 'kasir', branch: 'dago', password: 'rahasia123' }, tok.owner);
  assert.equal(u.status, 201, JSON.stringify(u.data));
  const t = await login('kasir.dago', 'rahasia123');
  assert.equal((await call('/admin/me', null, t)).data.user.branch.slug, 'dago');
  // Nonaktifkan → sesi langsung tidak berlaku.
  await call(`/admin/users/${u.data.id}`, { is_active: false }, tok.owner);
  assert.equal((await call('/admin/me', null, t)).status, 401);
  // Owner terakhir tidak bisa diturunkan.
  const owner = (await call('/admin/users', null, tok.owner)).data.find((x) => x.username === 'admin');
  assert.equal((await call(`/admin/users/${owner.id}`, { role: 'finance' }, tok.owner)).status, 409);
  const audit = await call('/admin/audit', null, tok.owner);
  assert.ok(audit.data.some((a) => a.action === 'user.create' && a.entity === 'kasir.dago'));
});

test('master lapangan & tarif: tambah lapangan, ubah tarif, aturan peak cabang', async () => {
  const c = await call('/admin/master/courts', { branch: 'kemang', name: 'Court 5 — Rooftop', type: 'outdoor', price_per_hour: 200000, peak_price_per_hour: 300000 }, tok.manager);
  assert.equal(c.status, 201, JSON.stringify(c.data));
  const bad = await call(`/admin/master/courts/${c.data.id}`, { price_per_hour: 400000, peak_price_per_hour: 300000 }, tok.manager);
  assert.equal(bad.status, 400); // peak < normal
  await call(`/admin/master/courts/${c.data.id}`, { price_per_hour: 220000, peak_price_per_hour: 320000 }, tok.manager);

  const quote = async (date, start) => (await call('/bookings/quote', { branch: 'kemang', court_id: c.data.id, date, start_hour: start, end_hour: start + 1 })).data;
  assert.equal((await quote(tue, 10)).total, 220000);
  assert.equal((await quote(tue, 18)).total, 320000);
  assert.equal((await quote(sat, 10)).total, 320000); // akhir pekan peak

  // Peak mulai jam 16 & akhir pekan tidak peak.
  const r = await call('/admin/master/branch/kemang', { peak_start_hour: 16, weekend_peak: false }, tok.manager);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await quote(tue, 16)).total, 320000);
  assert.equal((await quote(sat, 10)).total, 220000);
  await call('/admin/master/branch/kemang', { peak_start_hour: 17, weekend_peak: true }, tok.manager);

  // Lapangan dengan booking mendatang tidak bisa dinonaktifkan.
  const o = await call('/orders', { items: [{ branch: 'kemang', date: fri, court_id: c.data.id, start_hour: 9, end_hour: 10 }], customer_name: 'Rina', customer_phone: '081300001111' });
  assert.equal(o.status, 201);
  assert.equal((await call(`/admin/master/courts/${c.data.id}`, { is_active: false }, tok.manager)).status, 409);
});

test('kalender: hari libur = tarif peak, hari tutup menolak booking', async () => {
  const h = await call('/admin/calendar/days', { date: thu, kind: 'holiday', note: 'Libur nasional' }, tok.owner);
  assert.equal(h.status, 201, JSON.stringify(h.data));
  const q = await call('/bookings/quote', { branch: 'kemang', court_id: 1, date: thu, start_hour: 9, end_hour: 10 });
  const court = (await call('/admin/master?branch=kemang', null, tok.owner)).data.courts.find((x) => x.id === 1);
  assert.equal(q.data.total, court.peak_price_per_hour);

  const closedDay = addDays(thu, 7);
  const cl = await call('/admin/calendar/days', { date: closedDay, kind: 'closed', note: 'Renovasi' }, tok.manager);
  assert.equal(cl.status, 201);
  assert.equal(cl.data.branch_id, 1); // manajer → otomatis cabangnya
  const b = await call('/orders', { items: [{ branch: 'kemang', date: closedDay, court_id: 1, start_hour: 9, end_hour: 10 }], customer_name: 'Rina', customer_phone: '081300001111' });
  assert.equal(b.status, 400);
  assert.match(JSON.stringify(b.data), /tutup/i);
  const s = await call(`/branches/kemang/schedule?date=${closedDay}`);
  assert.equal(s.data.day.closed, true);
  assert.ok(s.data.courts[0].slots.every((x) => x.status === 'closed'));
  // Cabang lain tetap buka.
  assert.equal((await call(`/branches/pik/schedule?date=${closedDay}`)).data.day.closed, false);

  const month = await call(`/admin/calendar/month?branch=kemang&month=${closedDay.slice(0, 7)}`, null, tok.kasir);
  assert.equal(month.data.days.find((d) => d.date === closedDay).closed, true);
});

test('blokir jadwal: menolak bila bentrok booking, dan slot terblokir tidak bisa dibooking', async () => {
  const o = await call('/orders', { items: [{ branch: 'kemang', date: tue, court_id: 2, start_hour: 10, end_hour: 12 }], customer_name: 'Tono', customer_phone: '081300002222' });
  assert.equal(o.status, 201);
  const clash = await call('/admin/blocks', { branch: 'kemang', court_id: 2, date: tue, start_hour: 11, end_hour: 13, kind: 'maintenance', reason: 'Ganti net' }, tok.manager);
  assert.equal(clash.status, 409);
  assert.match(clash.data.details[0], /SP/);

  const ok = await call('/admin/blocks', { branch: 'kemang', court_id: 2, date: tue, start_hour: 14, end_hour: 16, kind: 'event', reason: 'Turnamen', repeat_weeks: 2 }, tok.manager);
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.equal(ok.data.created, 2);
  const b = await call('/orders', { items: [{ branch: 'kemang', date: addDays(tue, 7), court_id: 2, start_hour: 15, end_hour: 16 }], customer_name: 'Rina', customer_phone: '081300001111' });
  assert.equal(b.status, 409);
  const s = await call(`/branches/kemang/schedule?date=${tue}`);
  assert.equal(s.data.courts.find((c) => c.id === 2).slots.find((x) => x.hour === 14).status, 'blocked');
  // Kasir tidak boleh membuat blokir; manajer cabang lain tidak boleh.
  assert.equal((await call('/admin/blocks', { branch: 'kemang', date: tue, start_hour: 6, end_hour: 7, reason: 'x' }, tok.kasir)).status, 403);
  // Hapus
  assert.equal((await call(`/admin/blocks/${ok.data.ids[0]}`, null, tok.manager, 'DELETE')).status, 200);
});

let walkinCode;
test('walk-in di kasir: bayar tunai langsung lunas, tanpa no. HP tidak ada WhatsApp', async () => {
  const before = (await call('/admin/notifications?limit=300', null, tok.owner)).data.length;
  const w = await call('/admin/walkin', {
    branch: 'kemang', customer_name: 'Pak Joko', items: [{ court_id: 3, date: tue, start_hour: 7, end_hour: 9 }], payment_method: 'cash',
  }, tok.kasir);
  assert.equal(w.status, 201, JSON.stringify(w.data));
  assert.equal(w.data.status, 'paid');
  assert.equal(w.data.bookings[0].payment_method, 'cash');
  walkinCode = w.data.code;
  const after = (await call('/admin/notifications?limit=300', null, tok.owner)).data.length;
  assert.equal(after, before);
  // Kasir PIK tidak bisa walk-in di Kemang.
  assert.equal((await call('/admin/walkin', { branch: 'kemang', customer_name: 'X Y', items: [{ court_id: 3, date: tue, start_hour: 12, end_hour: 13 }] }, tok.kasirPik)).status, 403);
  // Slot yang sama ditolak.
  const dup = await call('/admin/walkin', { branch: 'kemang', customer_name: 'Bu Ani', items: [{ court_id: 3, date: tue, start_hour: 8, end_hour: 9 }] }, tok.kasir);
  assert.equal(dup.status, 409);
  // Walk-in belum bayar → bisa dilunasi dari menu transaksi.
  const later = await call('/admin/walkin', { branch: 'kemang', customer_name: 'Bu Ani', customer_phone: '0812-3456-7890', pay_now: false, items: [{ court_id: 3, date: tue, start_hour: 12, end_hour: 13 }] }, tok.kasir);
  assert.equal(later.data.status, 'pending');
  const paid = await call(`/admin/transactions/order/${later.data.code}/pay`, { method: 'qris' }, tok.kasir);
  assert.equal(paid.status, 200, JSON.stringify(paid.data));
  assert.equal(paid.data.order.status, 'paid');
});

test('transaksi & refund: batal pesanan lunas → perlu refund → refund dicatat finance', async () => {
  const list = await call(`/admin/transactions?q=${walkinCode}&from=${addDays(nowParts().date, -1)}`, null, tok.kasir);
  assert.equal(list.data.rows[0].source, 'walkin');
  const c = await call(`/admin/transactions/order/${walkinCode}/cancel`, { reason: 'Hujan deras' }, tok.manager);
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.ok(c.data.bookings.every((b) => b.status === 'cancelled'));
  const due = await call('/admin/transactions?status=refund', null, tok.finance);
  const row = due.data.rows.find((r) => r.code === walkinCode);
  assert.ok(row && row.refund_due > 0);
  // Kasir tidak boleh refund.
  assert.equal((await call('/admin/refunds', { type: 'order', code: walkinCode }, tok.kasir)).status, 403);
  assert.equal((await call('/admin/refunds', { type: 'order', code: walkinCode, amount: row.refund_due + 1 }, tok.finance)).status, 400);
  const r = await call('/admin/refunds', { type: 'order', code: walkinCode, method: 'cash', note: 'dikembalikan di kasir' }, tok.finance);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const again = await call('/admin/refunds', { type: 'order', code: walkinCode }, tok.finance);
  assert.equal(again.status, 409);
});

test('laporan pendapatan & okupansi: per layanan, refund, sumber walk-in', async () => {
  const r = await call(`/admin/reports/revenue?from=${nowParts().date}&to=${addDays(nowParts().date, 14)}`, null, tok.owner);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const k = r.data.branches.find((b) => b.slug === 'kemang');
  assert.ok(k.revenue.court > 0);
  assert.ok(k.revenue.refund > 0);
  assert.equal(k.revenue.net, k.revenue.gross - k.revenue.refund);
  assert.ok(k.capacity_hours > 0 && k.occupancy > 0);
  assert.ok(r.data.sources.walkin.bookings >= 1);
  const sum = r.data.branches.reduce((s, b) => s + b.revenue.net, 0);
  assert.equal(r.data.totals.revenue.net, sum);
  // Manajer hanya melihat cabangnya.
  const m = await call('/admin/reports/revenue', null, tok.manager);
  assert.deepEqual(m.data.branches.map((b) => b.slug), ['kemang']);
});

test('akuntansi: jurnal otomatis idempoten, laba rugi, neraca seimbang, arus kas cocok, konsolidasi = jumlah cabang', async () => {
  const pnl = await call('/admin/finance/pnl?from=2000-01-01&to=2100-01-01', null, tok.finance);
  assert.equal(pnl.status, 200);
  const again = await call('/admin/finance/pnl?from=2000-01-01&to=2100-01-01', null, tok.finance);
  assert.deepEqual(again.data.sections, pnl.data.sections); // sync tidak menggandakan jurnal
  const db = app.locals.db;
  const dupes = db.prepare('SELECT source_type, source_id, COUNT(*) n FROM journal_entries WHERE source_id IS NOT NULL GROUP BY 1,2 HAVING n > 1').all();
  assert.equal(dupes.length, 0);

  // Pendapatan lapangan = jumlah booking lunas (basis kas) + booking yang kemudian dibatalkan (direfund terpisah).
  const net = pnl.data.sections.find((s) => s.key === 'net');
  const branchIds = pnl.data.branches.map((b) => b.id);
  assert.equal(net.subtotal.total, branchIds.reduce((s, id) => s + net.subtotal.values[id], 0));
  const refund = pnl.data.sections.find((s) => s.key === 'contra').total;
  assert.ok(refund.values[1] > 0);

  // Jurnal manual: beban listrik Kemang.
  const bad = await call('/admin/finance/journals', { branch: 'kemang', date: nowParts().date, memo: 'x', lines: [{ account_code: '6-1200', debit: 100 }, { account_code: '1-1200', credit: 90 }] }, tok.finance);
  assert.equal(bad.status, 400);
  const j = await call('/admin/finance/journals', { branch: 'kemang', date: nowParts().date, memo: 'Listrik', lines: [{ account_code: '6-1200', debit: 1500000 }, { account_code: '1-1200', credit: 1500000 }] }, tok.finance);
  assert.equal(j.status, 201, JSON.stringify(j.data));
  const pnl2 = await call('/admin/finance/pnl?from=2000-01-01&to=2100-01-01&branch=kemang', null, tok.finance);
  assert.equal(pnl2.data.net_income.total, net.subtotal.values[1] - 1500000);

  const bs = await call('/admin/finance/balance-sheet?to=2100-01-01', null, tok.finance);
  assert.equal(bs.data.balanced, true);
  for (const b of bs.data.branches) {
    const one = await call(`/admin/finance/balance-sheet?to=2100-01-01&branch=${b.slug}`, null, tok.finance);
    assert.equal(one.data.balanced, true);
    assert.equal(one.data.total_assets.total, bs.data.total_assets.values[b.id]);
  }
  const cf = await call('/admin/finance/cash-flow?from=2000-01-01&to=2100-01-01', null, tok.finance);
  assert.equal(cf.data.reconciled, true);
  const kas = bs.data.assets[0].lines.filter((l) => ['1-1100', '1-1200'].includes(l.code)).reduce((s, l) => s + l.total, 0);
  assert.equal(cf.data.closing.total, kas);
  const tb = await call('/admin/finance/trial-balance?to=2100-01-01', null, tok.finance);
  assert.equal(tb.data.totals.debit, tb.data.totals.credit);

  // Kasir tidak bisa melihat; manajer hanya cabangnya.
  const mgr = await call('/admin/finance/balance-sheet', null, tok.manager);
  assert.deepEqual(mgr.data.branches.map((b) => b.slug), ['kemang']);
  assert.equal((await call('/admin/finance/journals', { branch: 'pik', date: nowParts().date, memo: 'x', lines: [] }, tok.manager)).status, 403);
});
