'use strict';
/** Fitur pengguna: keranjang multi-slot, pembayaran otomatis, e-tiket, WhatsApp, reschedule, jadwal real-time. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config');
const { createApp } = require('../src/app');
const { nowParts, addDays, dayOfWeek } = require('../src/time');

let server;
let base;
let app;
let adminToken;

before(async () => {
  app = createApp({ dbFile: ':memory:', demoBookings: false, background: false });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  adminToken = (await call('/admin/login', { password: 'admin123' })).data.token;
});
after(() => server.close());

async function call(path, body, token) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

function nextDow(dow, from = nowParts().date) {
  let d = addDays(from, 1);
  while (dayOfWeek(d) !== dow) d = addDays(d, 1);
  return d;
}
const tue = nextDow(2);
const wed = nextDow(3);
const customer = { customer_name: 'Sari Wulandari', customer_phone: '0813-1111-2222' };
const slot = (o) => ({ branch: 'kemang', date: tue, ...o });

async function paidOrder(items) {
  const order = await call('/orders', { items, ...customer });
  assert.equal(order.status, 201, JSON.stringify(order.data));
  const t = order.data.access_token;
  await call('/payments/start', { code: order.data.code, t, method: 'qris' });
  const st = await call('/payments/simulate', { code: order.data.code, t });
  assert.equal(st.data.paid, true);
  return (await call(`/orders/${order.data.code}?t=${t}`)).data;
}

test('keranjang: quote mendeteksi bentrok antar item & menjumlah total', async () => {
  const q = await call('/cart/quote', { items: [
    slot({ start_hour: 9, end_hour: 11, court_id: 1 }),
    slot({ start_hour: 10, end_hour: 11, court_id: 1 }), // bentrok dengan item 1
    slot({ start_hour: 10, end_hour: 11, court_id: 2 }),
    { branch: 'pik', date: wed, start_hour: 9, end_hour: 10, court_id: 6 },
  ] });
  assert.equal(q.status, 200);
  assert.equal(q.data.ok, false);
  assert.deepEqual(q.data.items.map((i) => i.ok), [true, false, true, true]);
  assert.match(q.data.items[1].details.join(), /sudah dibooking/);
  assert.equal(q.data.total, q.data.items.filter((i) => i.ok).reduce((s, i) => s + i.total, 0));
  // Quote tidak menyimpan apa pun
  const sched = await call(`/branches/kemang/schedule?date=${tue}`);
  assert.ok(sched.data.courts[0].slots.every((s) => s.status !== 'booked'));
  assert.equal((await call('/cart/quote', { items: [] })).status, 400);
  const many = Array.from({ length: config.CART_MAX_ITEMS + 1 }, (_, i) => slot({ start_hour: 7 + i, end_hour: 8 + i, court_id: 3 }));
  assert.equal((await call('/cart/quote', { items: many })).status, 400);
});

test('checkout multi-slot: satu pesanan, satu tagihan, slot langsung terkunci', async () => {
  const items = [slot({ start_hour: 9, end_hour: 11, court_id: 1, coach_id: 1 }), slot({ start_hour: 14, end_hour: 15, court_id: 2, equipment: [{ id: 1, qty: 2 }] })];
  const bad = await call('/orders', { items: [...items, slot({ start_hour: 10, end_hour: 11, court_id: 1 })], ...customer });
  assert.equal(bad.status, 409);
  assert.match(bad.data.details.join(), /^Slot 3: /);

  const r = await call('/orders', { items, ...customer });
  assert.equal(r.status, 201);
  assert.match(r.data.code, /^OR\d{6}[A-Z2-9]{5}$/);
  assert.equal(r.data.status, 'pending');
  assert.equal(r.data.bookings.length, 2);
  assert.ok(r.data.bookings.every((b) => b.status === 'pending' && !b.ticket_token && b.order_code === r.data.code));
  assert.equal(r.data.total_amount, r.data.bookings.reduce((s, b) => s + b.total_amount, 0));
  assert.ok(r.data.expires_at);

  const sched = await call(`/branches/kemang/schedule?date=${tue}`);
  assert.deepEqual(sched.data.courts.find((c) => c.id === 1).slots.filter((s) => s.status === 'booked').map((s) => s.hour), [9, 10]);

  // Akses pesanan: token tautan atau no. HP; token salah ditolak
  assert.equal((await call(`/orders/${r.data.code}?t=salah`)).status, 404);
  assert.equal((await call('/orders/lookup', { code: r.data.code, phone: '6281311112222' })).status, 200);

  // WhatsApp: instruksi pembayaran tercatat dengan tautan pesanan
  await tick();
  const wa = await call(`/admin/notifications?ref=${r.data.code}`, null, adminToken);
  assert.equal(wa.data[0].event, 'order_created');
  assert.equal(wa.data[0].to_phone, '081311112222');
  assert.match(wa.data[0].body, new RegExp(`/pesanan\\?code=${r.data.code}&t=`));
  assert.equal(wa.data[0].status, 'logged');

  // Batalkan satu booking yang belum dibayar → seluruh pesanan batal, slot terlepas
  const c = await call(`/bookings/${r.data.bookings[0].code}/cancel`, { t: r.data.access_token });
  assert.equal(c.data.status, 'cancelled');
  const o = await call(`/orders/${r.data.code}?t=${r.data.access_token}`);
  assert.equal(o.data.status, 'cancelled');
  assert.ok(o.data.bookings.every((b) => b.status === 'cancelled'));
});

test('pembayaran: QRIS/VA, ganti metode, lunas otomatis → e-tiket & WA', async () => {
  const r = await call('/orders', { items: [slot({ start_hour: 16, end_hour: 17, court_id: 3 }), slot({ start_hour: 17, end_hour: 18, court_id: 3 })], ...customer });
  const { code, access_token: t } = r.data;
  assert.equal((await call('/payments/start', { code, t, method: 'bitcoin' })).status, 400);

  const qris = await call('/payments/start', { code, t, method: 'qris' });
  assert.equal(qris.status, 200);
  assert.match(qris.data.payment.qr_svg, /^<svg /);
  assert.equal(qris.data.payment.amount, r.data.total_amount);
  // Metode sama → tagihan yang sama dipakai ulang
  assert.equal((await call('/payments/start', { code, t, method: 'qris' })).data.payment.id, qris.data.payment.id);

  const va = await call('/payments/start', { code, t, method: 'va_bca' });
  assert.equal(va.data.payment.bank, 'bca');
  assert.match(va.data.payment.va_number, /^\d{10,}$/);
  const mandiri = await call('/payments/start', { code, t, method: 'va_mandiri' });
  assert.ok(mandiri.data.payment.biller_code && mandiri.data.payment.va_number);

  let st = await call('/payments/status', { code, t });
  assert.equal(st.data.paid, false);
  assert.equal(st.data.payment.method, 'va_mandiri');

  st = await call('/payments/simulate', { code, t });
  assert.equal(st.data.paid, true);
  assert.equal(st.data.payment.status, 'paid');
  assert.equal((await call('/payments/simulate', { code, t })).status, 409);
  assert.equal((await call('/payments/start', { code, t, method: 'qris' })).status, 409);

  const o = (await call(`/orders/${code}?t=${t}`)).data;
  assert.equal(o.status, 'paid');
  assert.equal(o.payment_method, 'va_mandiri');
  assert.ok(o.bookings.every((b) => b.status === 'paid' && b.ticket_url && b.ticket_token));

  // E-tiket
  const b = o.bookings[0];
  const ticket = await call(`/tickets/${b.code}?t=${b.ticket_token}`);
  assert.equal(ticket.status, 200);
  assert.equal(ticket.data.state, 'valid');
  assert.match(ticket.data.qr_svg, /^<svg /);
  assert.match(ticket.data.customer_phone_masked, /^0813••••222$/);
  assert.equal((await call(`/tickets/${b.code}?t=${o.bookings[1].ticket_token}`)).status, 404);
  assert.equal((await call(`/tickets/${b.code}`)).status, 404);

  await tick();
  const wa = (await call(`/admin/notifications?ref=${code}`, null, adminToken)).data;
  const paidMsg = wa.find((n) => n.event === 'order_paid');
  assert.ok(paidMsg);
  for (const bk of o.bookings) assert.ok(paidMsg.body.includes(`/tiket?code=${bk.code}&t=${bk.ticket_token}`));
});

test('check-in e-tiket oleh admin hanya di hari main', async () => {
  const o = await paidOrder([slot({ start_hour: 20, end_hour: 21, court_id: 4 })]);
  const code = o.bookings[0].code;
  assert.equal((await call(`/admin/tickets/${code}/checkin`, {}, adminToken)).status, 409);
  app.locals.db.prepare('UPDATE bookings SET date = ? WHERE code = ?').run(nowParts().date, code);
  const ok = await call(`/admin/tickets/${code}/checkin`, {}, adminToken);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.state, 'checked_in');
  assert.equal((await call(`/admin/tickets/${code}/checkin`, {}, adminToken)).status, 409);
  assert.equal((await call(`/admin/tickets/${code}/checkin`, {})).status, 401);
});

test('reschedule mandiri: aturan harga, bentrok, batas waktu & jumlah', async () => {
  const o = await paidOrder([slot({ start_hour: 9, end_hour: 11, court_id: 2 })]);
  const b = o.bookings[0];
  const t = b.ticket_token;
  assert.equal(b.reschedule.allowed, true);

  // Ke jam sibuk (lebih mahal) ditolak
  const pricier = await call(`/bookings/${b.code}/reschedule`, { t, date: tue, start_hour: 18, preview: true });
  assert.equal(pricier.status, 409);
  assert.match(pricier.data.details[0], /selisih/);

  // Ke slot yang sudah terisi ditolak
  await paidOrder([slot({ start_hour: 13, end_hour: 14, court_id: 2 })]);
  const clash = await call(`/bookings/${b.code}/reschedule`, { t, date: tue, start_hour: 12 });
  assert.equal(clash.status, 409);
  assert.match(clash.data.details.join(), /sudah dibooking/);

  // Geser 1 jam (beririsan dengan jadwal lamanya sendiri) boleh; preview tidak mengubah apa pun
  const pv = await call(`/bookings/${b.code}/reschedule`, { t, date: tue, start_hour: 10, preview: true });
  assert.equal(pv.status, 200);
  assert.equal(pv.data.end_hour, 12);
  assert.equal((await call('/bookings/lookup', { code: b.code, t })).data.start_hour, 9);

  const done = await call(`/bookings/${b.code}/reschedule`, { t, date: wed, start_hour: 10, court_id: 1 });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.date, wed);
  assert.equal(done.data.start_hour, 10);
  assert.equal(done.data.court_id, 1);
  assert.equal(done.data.reschedule_count, 1);
  assert.equal(done.data.reschedule.allowed, false);
  // Slot lama terlepas, slot baru terisi
  const oldDay = await call(`/branches/kemang/schedule?date=${tue}`);
  assert.ok(oldDay.data.courts.find((c) => c.id === 2).slots.filter((s) => s.hour < 11).every((s) => s.status !== 'booked'));
  const newDay = await call(`/branches/kemang/schedule?date=${wed}`);
  assert.deepEqual(newDay.data.courts.find((c) => c.id === 1).slots.filter((s) => s.status === 'booked').map((s) => s.hour), [10, 11]);

  // Batas jumlah reschedule
  const again = await call(`/bookings/${b.code}/reschedule`, { t, date: wed, start_hour: 14, court_id: 1 });
  assert.equal(again.status, 409);
  await tick();
  const wa = (await call(`/admin/notifications?ref=${b.code}`, null, adminToken)).data;
  assert.equal(wa[0].event, 'booking_rescheduled');
  const events = (await call(`/admin/bookings/${b.id}/events`, null, adminToken)).data;
  assert.ok(events.some((e) => e.action === 'rescheduled'));

  // Batas waktu sebelum main
  const o2 = await paidOrder([{ branch: 'pik', date: tue, start_hour: 7, end_hour: 8, court_id: 6 }]);
  const saved = config.RESCHEDULE_MIN_HOURS;
  config.RESCHEDULE_MIN_HOURS = 24 * 400;
  try {
    const late = await call(`/bookings/${o2.bookings[0].code}/reschedule`, { t: o2.bookings[0].ticket_token, date: wed, start_hour: 8, court_id: 6 });
    assert.equal(late.status, 409);
    assert.match(late.data.details[0], /paling lambat/);
  } finally {
    config.RESCHEDULE_MIN_HOURS = saved;
  }
  // Booking yang belum dibayar tidak bisa di-reschedule
  const pending = await call('/orders', { items: [slot({ start_hour: 21, end_hour: 22, court_id: 2 })], ...customer });
  const pb = pending.data.bookings[0];
  assert.equal((await call(`/bookings/${pb.code}/reschedule`, { phone: customer.customer_phone, date: wed, start_hour: 9 })).status, 409);
});

test('jadwal real-time: rev berubah saat ada booking baru', async () => {
  const d = nextDow(4);
  const a = await call(`/branches/dago/schedule?date=${d}`);
  const same = await call(`/branches/dago/schedule?date=${d}`);
  assert.equal(a.data.rev, same.data.rev);
  await call('/orders', { items: [{ branch: 'dago', date: d, start_hour: 10, end_hour: 11, court_id: 10 }], ...customer });
  const b = await call(`/branches/dago/schedule?date=${d}`);
  assert.notEqual(a.data.rev, b.data.rev);
  assert.ok(b.data.server_time);
});

test('pengingat WhatsApp dikirim sekali, beberapa jam sebelum main', async () => {
  const now = nowParts();
  if (now.hour + 2 >= 23) return; // terlalu malam untuk disimulasikan hari ini
  const o = await paidOrder([slot({ start_hour: 9, end_hour: 10, court_id: 3 })]);
  app.locals.db.prepare('UPDATE bookings SET date = ?, start_hour = ?, end_hour = ? WHERE code = ?')
    .run(now.date, now.hour + 2, now.hour + 3, o.bookings[0].code);
  const svc = app.locals.services;
  // Booking dari test lain bisa ikut masuk jendela pengingat (tergantung jam saat test jalan).
  assert.ok(svc.sendDueReminders() >= 1);
  assert.ok(app.locals.db.prepare('SELECT reminder_sent_at FROM bookings WHERE code = ?').get(o.bookings[0].code).reminder_sent_at);
  assert.equal(svc.sendDueReminders(), 0);
  await tick();
  const wa = (await call(`/admin/notifications?ref=${o.bookings[0].code}`, null, adminToken)).data;
  assert.equal(wa[0].event, 'reminder');
});

test('kasir menandai lunas satu booking = seluruh pesanan lunas', async () => {
  const r = await call('/orders', { items: [slot({ start_hour: 8, end_hour: 9, court_id: 4 }), slot({ start_hour: 9, end_hour: 10, court_id: 4 })], ...customer });
  const id = r.data.bookings[0].id;
  const paid = await call(`/admin/bookings/${id}/status`, { status: 'paid' }, adminToken);
  assert.equal(paid.data.status, 'paid');
  const o = (await call(`/orders/${r.data.code}?t=${r.data.access_token}`)).data;
  assert.equal(o.status, 'paid');
  assert.equal(o.payment_method, 'kasir');
  assert.ok(o.bookings.every((b) => b.status === 'paid'));
});

test('pembayaran terlambat setelah kedaluwarsa: slot dipulihkan bila masih kosong', async () => {
  const r = await call('/orders', { items: [slot({ start_hour: 11, end_hour: 12, court_id: 1 })], ...customer });
  const { code, access_token: t } = r.data;
  await call('/payments/start', { code, t, method: 'qris' });
  const db = app.locals.db;
  db.prepare("UPDATE orders SET created_at = datetime('now', '-2 hours') WHERE code = ?").run(code);
  assert.equal((await call(`/orders/${code}?t=${t}`)).data.status, 'expired');
  // Gateway tetap mengonfirmasi pembayaran yang dibuat sebelum batas waktu
  const svc = app.locals.services;
  const p = db.prepare("SELECT * FROM payments WHERE external_id LIKE ? AND status IN ('pending','expired')").get(`${code}-%`);
  svc._internal.payments.apply(p, 'paid');
  const o = (await call(`/orders/${code}?t=${t}`)).data;
  assert.equal(o.status, 'paid');
  assert.equal(o.bookings[0].status, 'paid');
});
