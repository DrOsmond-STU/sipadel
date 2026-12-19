'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { nowParts, addDays, dayOfWeek } = require('../src/time');

let server;
let base;
let app;

before(async () => {
  app = createApp({ dbFile: ':memory:', demoBookings: false, background: false });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

async function call(path, body, token) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}

/** Cari tanggal ke depan dengan hari tertentu (0=Minggu..6=Sabtu). */
function nextDow(dow) {
  let d = addDays(nowParts().date, 1);
  while (dayOfWeek(d) !== dow) d = addDays(d, 1);
  return d;
}

const tuesday = nextDow(2);
const customer = { customer_name: 'Budi Santoso', customer_phone: '0812-3456-7890' };

test('daftar cabang & detail', async () => {
  const { data } = await call('/branches');
  assert.equal(data.length, 3);
  assert.ok(data.every((b) => b.court_count > 0 && b.restaurant_name));
  const detail = await call('/branches/kemang');
  assert.equal(detail.status, 200);
  assert.ok(detail.data.courts.length && detail.data.facilities.length && detail.data.restaurant.menu.length);
  assert.equal((await call('/branches/tidak-ada')).status, 404);
});

test('harga peak: weekday sore & weekend lebih mahal', async () => {
  const morning = await call('/bookings/quote', { branch: 'kemang', date: tuesday, start_hour: 9, end_hour: 10, court_id: 1 });
  const evening = await call('/bookings/quote', { branch: 'kemang', date: tuesday, start_hour: 18, end_hour: 19, court_id: 1 });
  const saturday = await call('/bookings/quote', { branch: 'kemang', date: nextDow(6), start_hour: 9, end_hour: 10, court_id: 1 });
  assert.equal(morning.data.total, 350000);
  assert.equal(evening.data.total, 450000);
  assert.equal(saturday.data.total, 450000);
  // 16.00–18.00 → 1 jam normal + 1 jam peak
  const mixed = await call('/bookings/quote', { branch: 'kemang', date: tuesday, start_hour: 16, end_hour: 18, court_id: 1 });
  assert.equal(mixed.data.total, 800000);
});

test('booking lapangan + pelatih + alat, lalu cegah double booking', async () => {
  const body = {
    branch: 'kemang', date: tuesday, start_hour: 19, end_hour: 21, court_id: 2, coach_id: 1,
    equipment: [{ id: 1, qty: 2 }], ...customer,
  };
  const ok = await call('/bookings', body);
  assert.equal(ok.status, 201);
  assert.match(ok.data.code, /^SP\d{6}[A-Z2-9]{5}$/);
  assert.equal(ok.data.status, 'pending');
  assert.equal(ok.data.customer_phone, '081234567890');
  assert.equal(ok.data.total_amount, 450000 * 2 + 400000 * 2 + 50000 * 2);

  // Lapangan tumpang tindih sebagian (20–22) harus ditolak
  const clash = await call('/bookings', { ...body, start_hour: 20, end_hour: 22, coach_id: null, equipment: [] });
  assert.equal(clash.status, 409);
  assert.match(clash.data.details.join(), /sudah dibooking/);

  // Pelatih yang sama di lapangan lain juga ditolak
  const coachClash = await call('/bookings', { ...body, court_id: 3, equipment: [] });
  assert.equal(coachClash.status, 409);
  assert.match(coachClash.data.details.join(), /sudah dipesan/);

  // Bersebelahan (21–22) boleh
  const adjacent = await call('/bookings', { ...body, start_hour: 21, end_hour: 22, coach_id: null, equipment: [] });
  assert.equal(adjacent.status, 201);

  const sched = await call(`/branches/kemang/schedule?date=${tuesday}`);
  const court2 = sched.data.courts.find((c) => c.id === 2);
  assert.deepEqual(court2.slots.filter((s) => s.status === 'booked').map((s) => s.hour), [19, 20, 21]);
});

test('stok peralatan berkurang di jam yang sama dan tidak bisa melebihi stok', async () => {
  const list = await call(`/branches/dago/equipment?date=${tuesday}&start=10&end=12`);
  const premium = list.data.find((e) => e.name.includes('Premium'));
  assert.equal(premium.available, premium.stock);
  const r1 = await call('/bookings', { branch: 'dago', date: tuesday, start_hour: 10, end_hour: 12, equipment: [{ id: premium.id, qty: premium.stock - 1 }], ...customer });
  assert.equal(r1.status, 201);
  const r2 = await call('/bookings', { branch: 'dago', date: tuesday, start_hour: 11, end_hour: 12, equipment: [{ id: premium.id, qty: 2 }], ...customer });
  assert.equal(r2.status, 409);
  assert.match(r2.data.details[0], /tersedia 1/);
  // Jam lain stok penuh lagi
  const later = await call(`/branches/dago/equipment?date=${tuesday}&start=13&end=14`);
  assert.equal(later.data.find((e) => e.id === premium.id).available, premium.stock);
});

test('pelatih di luar hari/jam kerja ditolak', async () => {
  // Coach Maria (id 2) libur hari Senin, jam kerja 08–20
  const monday = nextDow(1);
  const r = await call('/bookings', { branch: 'kemang', date: monday, start_hour: 10, end_hour: 11, coach_id: 2, ...customer });
  assert.equal(r.status, 409);
  assert.match(r.data.details[0], /tidak bertugas/);
  const coaches = await call(`/coaches?branch=kemang&date=${monday}&start=10&end=11`);
  assert.equal(coaches.data.find((c) => c.id === 2).available, false);
});

test('validasi input', async () => {
  const past = await call('/bookings', { branch: 'kemang', date: addDays(nowParts().date, -1), start_hour: 10, end_hour: 11, court_id: 1, ...customer });
  assert.equal(past.status, 400);
  const tooLong = await call('/bookings/quote', { branch: 'kemang', date: tuesday, start_hour: 10, end_hour: 16, court_id: 1 });
  assert.equal(tooLong.status, 400);
  const closed = await call('/bookings/quote', { branch: 'dago', date: tuesday, start_hour: 22, end_hour: 23, court_id: 9 });
  assert.equal(closed.status, 400);
  const wrongBranchCourt = await call('/bookings/quote', { branch: 'dago', date: tuesday, start_hour: 10, end_hour: 11, court_id: 1 });
  assert.equal(wrongBranchCourt.status, 409);
  const empty = await call('/bookings/quote', { branch: 'kemang', date: tuesday, start_hour: 10, end_hour: 11 });
  assert.equal(empty.status, 409);
  const badPhone = await call('/bookings', { branch: 'kemang', date: tuesday, start_hour: 10, end_hour: 11, court_id: 1, customer_name: 'A B', customer_phone: '12345' });
  assert.equal(badPhone.status, 400);
});

test('cek booking, bayar, batal', async () => {
  const { data: bk } = await call('/bookings', { branch: 'pik', date: tuesday, start_hour: 8, end_hour: 9, court_id: 6, ...customer });
  assert.equal((await call('/bookings/lookup', { code: bk.code, phone: '089999999999' })).status, 404);
  const found = await call('/bookings/lookup', { code: bk.code.toLowerCase(), phone: '+6281234567890' });
  assert.equal(found.status, 200);
  const paid = await call(`/bookings/${bk.code}/pay`, { phone: customer.customer_phone, method: 'qris' });
  assert.equal(paid.data.status, 'paid');
  assert.equal((await call(`/bookings/${bk.code}/pay`, { phone: customer.customer_phone, method: 'qris' })).status, 409);
  const cancelled = await call(`/bookings/${bk.code}/cancel`, { phone: customer.customer_phone });
  assert.equal(cancelled.data.status, 'cancelled');
  // Slot kembali tersedia setelah batal
  const again = await call('/bookings', { branch: 'pik', date: tuesday, start_hour: 8, end_hour: 9, court_id: 6, ...customer });
  assert.equal(again.status, 201);
});

test('booking pending kedaluwarsa melepas slot', async () => {
  const { data: bk } = await call('/bookings', { branch: 'pik', date: tuesday, start_hour: 12, end_hour: 13, court_id: 7, ...customer });
  app.locals.db.prepare("UPDATE bookings SET created_at = datetime('now', '-2 hours') WHERE code = ?").run(bk.code);
  const r = await call('/bookings', { branch: 'pik', date: tuesday, start_hour: 12, end_hour: 13, court_id: 7, ...customer });
  assert.equal(r.status, 201);
  const old = await call('/bookings/lookup', { code: bk.code, phone: customer.customer_phone });
  assert.equal(old.data.status, 'expired');
});

test('admin: login, ringkasan, ubah status', async () => {
  assert.equal((await call('/admin/summary')).status, 401);
  assert.equal((await call('/admin/login', { password: 'salah' })).status, 401);
  const { data: { token } } = await call('/admin/login', { password: 'admin123' });
  const summary = await call(`/admin/summary?date=${tuesday}`, null, token);
  assert.equal(summary.status, 200);
  assert.ok(summary.data.totals.bookings > 0);
  const list = await call(`/admin/bookings?date=${tuesday}&status=pending`, null, token);
  assert.ok(list.data.length > 0);
  const id = list.data[0].id;
  const paid = await call(`/admin/bookings/${id}/status`, { status: 'paid' }, token);
  assert.equal(paid.data.status, 'paid');
  assert.equal(paid.data.payment_method, 'kasir');
  const done = await call(`/admin/bookings/${id}/status`, { status: 'completed' }, token);
  assert.equal(done.data.status, 'completed');
  const invalid = await call(`/admin/bookings/${id}/status`, { status: 'pending' }, token);
  assert.equal(invalid.status, 409);
});

// ------------------------------------------------------------------ F&B
test('F&B: menu, quote, validasi', async () => {
  const menu = await call('/branches/kemang/menu');
  assert.equal(menu.status, 200);
  assert.ok(menu.data.items.length && menu.data.categories.length);
  assert.equal(typeof menu.data.restaurant.is_open_now, 'boolean');
  const [a, b] = menu.data.items;
  const qt = await call('/fnb/quote', { branch: 'kemang', items: [{ id: a.id, qty: 2 }, { id: b.id, qty: 1 }] });
  assert.equal(qt.status, 200);
  const sub = a.price * 2 + b.price;
  const svc = Math.round(sub * 0.05);
  assert.equal(qt.data.subtotal, sub);
  assert.equal(qt.data.service_charge, svc);
  assert.equal(qt.data.total, sub + svc + Math.round((sub + svc) * 0.1));

  assert.equal((await call('/fnb/quote', { branch: 'kemang', items: [] })).status, 400);
  assert.equal((await call('/fnb/quote', { branch: 'kemang', items: [{ id: a.id, qty: 99 }] })).status, 409);
  // Menu cabang lain tidak boleh dipesan di cabang ini
  const other = await call('/branches/pik/menu');
  const foreign = other.status === 200 ? other.data.items[0].id : 999999;
  assert.equal((await call('/fnb/quote', { branch: 'kemang', items: [{ id: foreign, qty: 1 }] })).status, 409);
  const noService = await call('/fnb/orders', { branch: 'kemang', items: [{ id: a.id, qty: 1 }], ...customer });
  assert.equal(noService.status, 400);
});

test('F&B: antar ke lapangan terkait booking, bayar, admin dapur, batal otomatis', async () => {
  const menu = (await call('/branches/kemang/menu')).data;
  const item = menu.items.find((m) => m.is_available);
  const booking = await call('/bookings', {
    branch: 'kemang', date: tuesday, start_hour: 10, end_hour: 11, court_id: 4, coach_id: null, equipment: [], ...customer,
  });
  assert.equal(booking.status, 201);
  const base = { branch: 'kemang', items: [{ id: item.id, qty: 2 }], service_type: 'court', booking_code: booking.data.code, ...customer };

  // No. HP berbeda → booking dianggap tidak ditemukan
  const wrong = await call('/fnb/orders', { ...base, customer_phone: '081111111111' });
  assert.equal(wrong.status, 404);

  const ok = await call('/fnb/orders', base);
  assert.equal(ok.status, 201);
  assert.match(ok.data.code, /^FB\d{6}[A-Z2-9]{5}$/);
  assert.equal(ok.data.serve_hour, 10);
  assert.equal(ok.data.order_date, tuesday);
  assert.equal(ok.data.status, 'received');
  assert.equal(ok.data.payment_status, 'unpaid');
  assert.equal(ok.data.court_name, booking.data.court_name);

  // Bukti booking memuat pesanan F&B
  const lk = await call('/bookings/lookup', { code: booking.data.code, phone: customer.customer_phone });
  assert.equal(lk.data.fnb_orders.length, 1);

  // Cek pesanan & bayar
  assert.equal((await call('/fnb/orders/lookup', { code: ok.data.code, phone: '0800000000' })).status, 404);
  const paid = await call(`/fnb/orders/${ok.data.code}/pay`, { phone: customer.customer_phone, method: 'qris' });
  assert.equal(paid.data.payment_status, 'paid');

  // Admin: alur dapur
  const { data: { token } } = await call('/admin/login', { password: 'admin123' });
  const list = await call(`/admin/fnb/orders?date=${tuesday}&status=active`, null, token);
  const row = list.data.find((o) => o.code === ok.data.code);
  assert.ok(row && row.items_summary.includes('×2'));
  assert.equal((await call(`/admin/fnb/orders/${row.id}/status`, { status: 'served' }, token)).status, 409);
  const prep = await call(`/admin/fnb/orders/${row.id}/status`, { status: 'preparing' }, token);
  assert.equal(prep.data.status, 'preparing');
  // Pelanggan tidak bisa batal setelah dapur mulai menyiapkan
  assert.equal((await call(`/fnb/orders/${ok.data.code}/cancel`, { phone: customer.customer_phone })).status, 409);
  const summary = await call(`/admin/summary?date=${tuesday}`, null, token);
  assert.ok(summary.data.fnb.orders >= 1 && summary.data.fnb.revenue >= ok.data.total);

  // Pesanan kedua masih "received" → ikut batal ketika booking dibatalkan
  const second = await call('/fnb/orders', base);
  assert.equal(second.status, 201);
  const cancelBk = await call(`/bookings/${booking.data.code}/cancel`, { phone: customer.customer_phone });
  assert.equal(cancelBk.status, 200);
  const after = await call('/fnb/orders/lookup', { code: second.data.code, phone: customer.customer_phone });
  assert.equal(after.data.status, 'cancelled');
  const stillPrep = await call('/fnb/orders/lookup', { code: ok.data.code, phone: customer.customer_phone });
  assert.equal(stillPrep.data.status, 'preparing');

  // Booking yang sudah batal tidak bisa dipakai lagi
  assert.equal((await call('/fnb/orders', base)).status, 409);
});

test('F&B: menu habis tidak bisa dipesan', async () => {
  const { data: { token } } = await call('/admin/login', { password: 'admin123' });
  const menu = (await call('/admin/fnb/menu?branch=kemang', null, token)).data;
  const item = menu.items[menu.items.length - 1];
  const off = await call(`/admin/fnb/menu/${item.id}`, { is_available: 'false' }, token);
  assert.equal(off.data.is_available, 0);
  const qt = await call('/fnb/quote', { branch: 'kemang', items: [{ id: item.id, qty: 1 }] });
  assert.equal(qt.status, 409);
  assert.match(qt.data.details.join(), /habis/);
  const on = await call(`/admin/fnb/menu/${item.id}`, { is_available: true }, token);
  assert.equal(on.data.is_available, 1);
});

test('F&B: makan di tempat mengikuti jam buka restoran', async () => {
  const menu = (await call('/branches/kemang/menu')).data;
  const item = menu.items.find((m) => m.is_available);
  const res = await call('/fnb/orders', {
    branch: 'kemang', items: [{ id: item.id, qty: 1 }], service_type: 'dine_in', table_no: '7', ...customer, notes: 'tidak pedas',
  });
  if (menu.restaurant.is_open_now) {
    assert.equal(res.status, 201);
    assert.equal(res.data.table_no, '7');
    assert.equal(res.data.serve_hour, null);
    assert.equal(res.data.order_date, nowParts().date);
    const cancel = await call(`/fnb/orders/${res.data.code}/cancel`, { phone: customer.customer_phone });
    assert.equal(cancel.data.status, 'cancelled');
  } else {
    assert.equal(res.status, 409);
    assert.match(res.data.error, /tutup/);
  }
});
