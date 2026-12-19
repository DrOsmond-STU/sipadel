'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { nowParts } = require('../src/time');

let app;
let server;
let base;

test.before(async () => {
  app = createApp({ dbFile: ':memory:', demoBookings: true, background: false });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => server.close());

async function call(path, body, token) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}
const login = async (username) => (await call('/admin/login', { username, password: 'demo1234' })).data.token;

test('data contoh: semua modul terisi dan saling cocok', async () => {
  const db = app.locals.db;
  const n = (sql, ...p) => db.prepare(sql).get(...p).n;
  const today = nowParts().date;
  // Booking online & walk-in, berbagai status, pelatih, sewa alat, reschedule
  assert.ok(n("SELECT COUNT(*) n FROM orders WHERE source = 'online' AND status = 'paid'") > 500);
  assert.ok(n("SELECT COUNT(*) n FROM orders WHERE source = 'walkin'") > 100);
  for (const s of ['expired', 'cancelled', 'pending']) assert.ok(n('SELECT COUNT(*) n FROM orders WHERE status = ?', s) > 0, s);
  assert.ok(n("SELECT COUNT(*) n FROM bookings WHERE status = 'completed' AND checked_in_at IS NOT NULL") > 100);
  assert.ok(n('SELECT COUNT(*) n FROM bookings WHERE coach_id IS NOT NULL') > 50);
  assert.ok(n('SELECT COUNT(*) n FROM booking_equipment') > 100);
  assert.ok(n('SELECT COUNT(*) n FROM bookings WHERE reschedule_count > 0') > 0);
  assert.ok(n("SELECT COUNT(*) n FROM bookings WHERE date > ? AND status = 'paid'", today) > 50, 'jadwal ke depan terisi');
  // Restoran: hari ini & riwayat
  assert.ok(n("SELECT COUNT(*) n FROM fnb_orders WHERE payment_status = 'paid'") > 500);
  assert.ok(n("SELECT COUNT(*) n FROM fnb_orders WHERE service_type = 'court' AND booking_id IS NOT NULL") > 50);
  // Refund, blokir, kalender, WhatsApp, audit
  assert.ok(n('SELECT COUNT(*) n FROM refunds') > 0);
  assert.ok(n("SELECT COUNT(*) n FROM court_blocks WHERE kind = 'maintenance'") > 0);
  assert.ok(n("SELECT COUNT(*) n FROM calendar_days WHERE kind = 'closed'") > 0);
  assert.ok(n("SELECT COUNT(*) n FROM notifications WHERE event = 'order_paid'") > 0);
  assert.ok(n("SELECT COUNT(*) n FROM audit_log WHERE action = 'walkin'") > 0);
  // Tidak ada pesan contoh yang bisa terkirim ke nomor sungguhan
  assert.equal(n("SELECT COUNT(*) n FROM orders o JOIN demo_refs d ON d.ref_type = 'order' AND d.ref_id = o.id WHERE o.customer_phone NOT IN ('-') AND o.customer_phone NOT LIKE '0800%'"), 0);
  assert.equal(n("SELECT COUNT(*) n FROM notifications WHERE status = 'queued'"), 0);
  // Tidak ada slot ganda di lapangan yang sama
  assert.equal(n(`SELECT COUNT(*) n FROM bookings a JOIN bookings b ON a.court_id = b.court_id AND a.date = b.date AND a.id < b.id
    AND a.start_hour < b.end_hour AND b.start_hour < a.end_hour
    WHERE a.status IN ('pending','paid','completed') AND b.status IN ('pending','paid','completed')`), 0);

  // Dipanggil ulang: tidak menggandakan data
  const before = n('SELECT COUNT(*) n FROM bookings');
  app.locals.demo.fill();
  assert.ok(n('SELECT COUNT(*) n FROM bookings') - before <= 3);
});

test('data contoh: laporan pendapatan & keuangan terisi dan seimbang', async () => {
  const fin = await login('finance');
  const rev = (await call('/admin/reports/revenue', null, fin)).data;
  assert.ok(rev.totals.revenue.court > 0 && rev.totals.revenue.fnb > 0 && rev.totals.occupancy > 10);
  const bs = (await call('/admin/finance/balance-sheet', null, fin)).data;
  assert.equal(JSON.stringify(bs).includes('"balanced":true'), true);
  const cf = (await call('/admin/finance/cash-flow', null, fin)).data;
  assert.equal(JSON.stringify(cf).includes('"reconciled":true'), true);
  const pnl = (await call('/admin/finance/pnl', null, fin)).data;
  assert.ok(JSON.stringify(pnl).length > 1000);
  const refunds = (await call('/admin/transactions?status=refund&from=2020-01-01', null, fin)).data;
  assert.ok(refunds.rows.length > 0, 'ada transaksi yang perlu refund');
  // Kasir cabang hanya melihat cabangnya, dan datanya ada.
  const kasir = await login('kasir.dago');
  const tx = (await call('/admin/transactions', null, kasir)).data;
  assert.ok(tx.rows.length > 0 && tx.rows.every((r) => r.branch_id === tx.rows[0].branch_id));
});
