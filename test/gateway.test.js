'use strict';
/** Integrasi Midtrans (dengan fetch palsu) & pengiriman WhatsApp lewat Fonnte. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const config = require('../src/config');
const { nowParts, addDays } = require('../src/time');
const { openDatabase } = require('../src/db');
const { createNotifier } = require('../src/notify');
const { mapMidtransStatus } = require('../src/payments');

const SERVER_KEY = 'SB-Mid-server-TEST';
const saved = {};
const calls = [];
let remote = {}; // order_id → status transaksi di "Midtrans"
let server;
let base;
let app;

function fakeFetch(url, init = {}) {
  const u = new URL(url);
  const body = init.body ? JSON.parse(init.body) : null;
  calls.push({ method: init.method, path: u.pathname, body, auth: init.headers.Authorization });
  const json = (data) => Promise.resolve({ ok: true, status: 200, json: async () => data });
  if (u.pathname === '/v2/charge') {
    const id = body.transaction_details.order_id;
    remote[id] = { transaction_status: 'pending', gross_amount: `${body.transaction_details.gross_amount}.00` };
    if (body.payment_type === 'qris') return json({ status_code: '201', transaction_id: `trx-${id}`, qr_string: `00020101021226QRIS${id}` });
    if (body.payment_type === 'bank_transfer') {
      return json({ status_code: '201', transaction_id: `trx-${id}`, va_numbers: [{ bank: body.bank_transfer.bank, va_number: '12345678901' }] });
    }
    return json({ status_code: '201', transaction_id: `trx-${id}`, bill_key: '998877', biller_code: '70012' });
  }
  const m = u.pathname.match(/^\/v2\/(.+)\/(status|cancel)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (m[2] === 'cancel' && remote[id]) remote[id].transaction_status = 'cancel';
    return json({ status_code: '200', transaction_id: `trx-${id}`, ...(remote[id] || { status_code: '404' }) });
  }
  return json({ status_code: '404' });
}

const sign = (n) => crypto.createHash('sha512').update(`${n.order_id}${n.status_code}${n.gross_amount}${SERVER_KEY}`).digest('hex');

before(async () => {
  for (const k of ['PAYMENT_PROVIDER', 'PAYMENT_SIMULATION', 'MIDTRANS_SERVER_KEY']) saved[k] = config[k];
  Object.assign(config, { PAYMENT_PROVIDER: 'midtrans', PAYMENT_SIMULATION: false, MIDTRANS_SERVER_KEY: SERVER_KEY });
  // createApp dimuat setelah konfigurasi diubah
  const { createApp } = require('../src/app');
  app = createApp({ dbFile: ':memory:', demoBookings: false, background: false, fetchImpl: fakeFetch });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); Object.assign(config, saved); });

async function call(path, body) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}
const customer = { customer_name: 'Rudi Hartono', customer_phone: '081299990000' };
const day = addDays(nowParts().date, 3);
let hour = 7;
const newOrder = () => {
  hour += 1;
  return call('/orders', { items: [{ branch: 'pik', date: day, start_hour: hour, end_hour: hour + 1, court_id: 6 }], ...customer });
};

test('status Midtrans dipetakan dengan benar', () => {
  assert.equal(mapMidtransStatus('settlement'), 'paid');
  assert.equal(mapMidtransStatus('capture', 'accept'), 'paid');
  assert.equal(mapMidtransStatus('capture', 'challenge'), 'pending');
  assert.equal(mapMidtransStatus('expire'), 'expired');
  assert.equal(mapMidtransStatus('deny'), 'failed');
});

test('Midtrans: charge QRIS & VA memakai server key dan batas waktu hold', async () => {
  const { data: o } = await newOrder();
  const qris = await call('/payments/start', { code: o.code, t: o.access_token, method: 'qris' });
  assert.equal(qris.status, 200, JSON.stringify(qris.data));
  assert.match(qris.data.payment.qr_svg, /^<svg /);
  const charge = calls.find((c) => c.path === '/v2/charge');
  assert.equal(charge.auth, `Basic ${Buffer.from(`${SERVER_KEY}:`).toString('base64')}`);
  assert.equal(charge.body.payment_type, 'qris');
  assert.equal(charge.body.transaction_details.order_id, `${o.code}-1`);
  assert.equal(charge.body.transaction_details.gross_amount, o.total_amount);
  assert.ok(charge.body.custom_expiry.expiry_duration >= config.HOLD_MINUTES - 1);

  const va = await call('/payments/start', { code: o.code, t: o.access_token, method: 'va_bni' });
  assert.equal(va.data.payment.va_number, '12345678901');
  assert.ok(calls.some((c) => c.path === `/v2/${o.code}-1/cancel`), 'tagihan QRIS lama dibatalkan di Midtrans');
  // Simulasi tidak tersedia saat memakai gateway sungguhan
  assert.equal((await call('/payments/simulate', { code: o.code, t: o.access_token })).status, 403);
  assert.equal((await call(`/bookings/${o.bookings[0].code}/pay`, { phone: customer.customer_phone, method: 'qris' })).status, 403);
});

test('Midtrans: webhook diverifikasi signature & nominal, lalu pesanan lunas', async () => {
  const { data: o } = await newOrder();
  await call('/payments/start', { code: o.code, t: o.access_token, method: 'qris' });
  const n = { order_id: `${o.code}-1`, status_code: '200', gross_amount: `${o.total_amount}.00`, transaction_status: 'settlement', transaction_id: 'abc' };

  assert.equal((await call('/payments/midtrans/notify', { ...n, signature_key: 'palsu' })).status, 403);
  const wrongAmount = { ...n, gross_amount: '1.00' };
  assert.equal((await call('/payments/midtrans/notify', { ...wrongAmount, signature_key: sign(wrongAmount) })).status, 400);
  const unknown = { ...n, order_id: 'TIDAK-ADA-1' };
  assert.equal((await call('/payments/midtrans/notify', { ...unknown, signature_key: sign(unknown) })).data.ignored, true);

  const ok = await call('/payments/midtrans/notify', { ...n, signature_key: sign(n) });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.status, 'paid');
  // Notifikasi ganda tidak menimbulkan masalah
  assert.equal((await call('/payments/midtrans/notify', { ...n, signature_key: sign(n) })).status, 200);
  const view = (await call(`/orders/${o.code}?t=${o.access_token}`)).data;
  assert.equal(view.status, 'paid');
  assert.equal(view.payment_method, 'qris');
  assert.ok(view.bookings[0].ticket_url);
});

test('Midtrans: tanpa webhook, status lunas terdeteksi saat halaman memantau pembayaran', async () => {
  const { data: o } = await newOrder();
  await call('/payments/start', { code: o.code, t: o.access_token, method: 'va_bca' });
  let st = await call('/payments/status', { code: o.code, t: o.access_token });
  assert.equal(st.data.paid, false);
  remote[`${o.code}-1`].transaction_status = 'settlement';
  // Dibatasi sekali per 5 detik per tagihan
  app.locals.db.prepare("UPDATE payments SET checked_at = datetime('now', '-1 minute')").run();
  st = await call('/payments/status', { code: o.code, t: o.access_token });
  assert.equal(st.data.paid, true);
  assert.equal(st.data.status, 'paid');
});

test('WhatsApp via Fonnte: terkirim, dan dicoba ulang bila gagal', async () => {
  const db = openDatabase(':memory:');
  const sent = [];
  let fail = 1;
  const fetchImpl = async (url, init) => {
    sent.push({ url, auth: init.headers.Authorization, body: new URLSearchParams(init.body) });
    if (fail-- > 0) return { ok: true, status: 200, json: async () => ({ status: false, reason: 'device offline' }) };
    return { ok: true, status: 200, json: async () => ({ status: true }) };
  };
  const notifier = createNotifier(db, { WA_PROVIDER: 'fonnte', FONNTE_TOKEN: 'tok123' }, { fetchImpl });
  notifier.queue('order_created', '081200001111', 'Halo *tes*', 'OR1');
  await new Promise((r) => setTimeout(r, 30));
  let row = db.prepare('SELECT * FROM notifications').get();
  assert.equal(row.status, 'queued');
  assert.equal(row.error, 'device offline');
  await notifier.flush();
  row = db.prepare('SELECT * FROM notifications').get();
  assert.equal(row.status, 'sent');
  assert.equal(sent.length, 2);
  assert.equal(sent[1].url, 'https://api.fonnte.com/send');
  assert.equal(sent[1].auth, 'tok123');
  assert.equal(sent[1].body.get('target'), '081200001111');
  assert.equal(sent[1].body.get('message'), 'Halo *tes*');

  const noToken = createNotifier(db, { WA_PROVIDER: 'fonnte', FONNTE_TOKEN: '' }, { fetchImpl });
  noToken.queue('x', '081200002222', 'tes', 'OR2');
  for (let i = 0; i < 3; i++) await noToken.flush(); // eslint-disable-line no-await-in-loop
  assert.equal(db.prepare("SELECT status FROM notifications WHERE ref_code = 'OR2'").get().status, 'failed');
});
