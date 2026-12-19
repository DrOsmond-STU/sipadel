'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const config = require('./config');
const { openDatabase } = require('./db');
const { seed, seedDemoBookings, seedDemoFnb } = require('./seed');
const { createServices, AppError } = require('./services');
const { nowParts } = require('./time');

function createApp({
  dbFile = path.join(__dirname, '..', 'data', 'sipadel.db'),
  demoBookings = process.env.SEED_DEMO_BOOKINGS !== 'false',
  background = true,
  fetchImpl,
} = {}) {
  const db = openDatabase(dbFile);
  const fresh = seed(db);
  if (fresh && demoBookings) seedDemoBookings(db, nowParts().date);
  if (demoBookings) seedDemoFnb(db, nowParts().date);
  const svc = createServices(db, { fetchImpl });
  if (background) svc.startBackground();
  const app = express();

  app.disable('x-powered-by');
  // Di belakang reverse proxy (Apache/Nginx) di mesin yang sama: pakai IP asli dari X-Forwarded-For.
  app.set('trust proxy', 'loopback');
  app.use(express.json({ limit: '50kb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  const wrap = (fn) => (req, res, next) => {
    try { res.json(fn(req, res)); } catch (err) { next(err); }
  };
  const wrapAsync = (fn) => (req, res, next) => {
    Promise.resolve().then(() => fn(req, res)).then((data) => res.json(data), next);
  };
  /** Otorisasi pelanggan: no. HP pemesan atau token dari tautan (WhatsApp / e-tiket). */
  const authOf = (req) => ({ phone: req.body?.phone ?? req.query.phone, t: req.body?.t ?? req.query.t });
  const intOrUndef = (v) => (v === undefined || v === '' ? undefined : Number(v));

  // --------------------------------------------------------------- public API
  const api = express.Router();

  api.get('/config', wrap(() => ({
    today: nowParts().date,
    booking_window_days: config.BOOKING_WINDOW_DAYS,
    min_duration: config.MIN_DURATION,
    max_duration: config.MAX_DURATION,
    hold_minutes: config.HOLD_MINUTES,
    cancel_min_hours: config.CANCEL_MIN_HOURS,
    peak_start_hour: config.PEAK_START_HOUR,
    payment_simulation: config.PAYMENT_SIMULATION,
    payment_provider: config.PAYMENT_PROVIDER,
    payment_methods: config.PAYMENT_METHODS,
    cart_max_items: config.CART_MAX_ITEMS,
    reschedule_min_hours: config.RESCHEDULE_MIN_HOURS,
    reschedule_max: config.RESCHEDULE_MAX,
    wa_provider: config.WA_PROVIDER,
    fnb_service_pct: config.FNB_SERVICE_PCT,
    fnb_tax_pct: config.FNB_TAX_PCT,
  })));

  api.get('/branches', wrap(() => svc.listBranches()));
  api.get('/branches/:slug', wrap((req) => svc.branchDetail(req.params.slug)));
  api.get('/branches/:slug/schedule', wrap((req) => svc.schedule(req.params.slug, req.query.date || nowParts().date)));
  api.get('/branches/:slug/equipment', wrap((req) => svc.listEquipment(
    req.params.slug, req.query.date, intOrUndef(req.query.start), intOrUndef(req.query.end),
  )));
  api.get('/coaches', wrap((req) => svc.listCoaches({
    branch: req.query.branch, date: req.query.date,
    start: intOrUndef(req.query.start), end: intOrUndef(req.query.end),
  })));

  api.post('/bookings/quote', wrap((req) => svc.quote(req.body || {})));
  api.post('/bookings', (req, res, next) => {
    try { res.status(201).json(svc.createBooking(req.body || {})); } catch (err) { next(err); }
  });
  api.post('/bookings/lookup', wrap((req) => svc.findBooking(req.body?.code, req.body?.phone, req.body?.t)));
  api.post('/bookings/:code/pay', wrapAsync((req) => svc.payBooking(req.params.code, req.body?.phone, req.body?.method)));
  api.post('/bookings/:code/cancel', wrap((req) => svc.cancelBooking(req.params.code, req.body?.phone, req.body?.t)));
  api.post('/bookings/:code/reschedule', wrap((req) => svc.rescheduleBooking(req.params.code, authOf(req), req.body || {})));

  // Keranjang multi-slot → satu pesanan (OR…) → satu tagihan
  api.post('/cart/quote', wrap((req) => svc.quoteCart(req.body || {})));
  api.post('/orders', (req, res, next) => {
    try { res.status(201).json(svc.createOrder(req.body || {})); } catch (err) { next(err); }
  });
  api.post('/orders/lookup', wrap((req) => svc.getOrder(req.body?.code, authOf(req))));
  api.get('/orders/:code', wrap((req) => svc.getOrder(req.params.code, authOf(req))));
  api.post('/orders/:code/cancel', wrap((req) => svc.cancelOrder(req.params.code, authOf(req))));

  // Pembayaran (QRIS / Virtual Account) untuk pesanan OR…/SP… dan pesanan restoran FB…
  api.post('/payments/start', wrapAsync((req) => svc.startPayment(req.body?.code, authOf(req), req.body?.method)));
  api.post('/payments/status', wrapAsync((req) => svc.paymentStatus(req.body?.code, authOf(req))));
  api.post('/payments/simulate', wrapAsync((req) => svc.simulatePayment(req.body?.code, authOf(req))));
  api.post('/payments/midtrans/notify', wrap((req) => svc.handleMidtransNotification(req.body)));

  // E-tiket
  api.get('/tickets/:code', wrap((req) => svc.getTicket(req.params.code, req.query.t)));

  // Restoran (F&B)
  api.get('/branches/:slug/menu', wrap((req) => svc.fnbMenu(req.params.slug)));
  api.post('/fnb/quote', wrap((req) => svc.fnbQuote(req.body || {})));
  api.post('/fnb/orders', (req, res, next) => {
    try { res.status(201).json(svc.fnbCreateOrder(req.body || {})); } catch (err) { next(err); }
  });
  api.post('/fnb/orders/lookup', wrap((req) => svc.fnbFindOrder(req.body?.code, req.body?.phone)));
  api.post('/fnb/orders/:code/pay', wrapAsync((req) => svc.fnbPayOrder(req.params.code, req.body?.phone, req.body?.method)));
  api.post('/fnb/orders/:code/cancel', wrap((req) => svc.fnbCancelOrder(req.params.code, req.body?.phone)));

  // ---------------------------------------------------------------- admin API
  const sessions = new Map();
  const loginAttempts = new Map();

  api.post('/admin/login', (req, res, next) => {
    try {
      const ip = req.ip || 'unknown';
      const att = loginAttempts.get(ip) || { n: 0, until: 0 };
      if (att.until > Date.now()) throw new AppError(429, 'Terlalu banyak percobaan login. Coba lagi beberapa menit lagi.');
      const given = Buffer.from(String(req.body?.password || ''));
      const expected = Buffer.from(config.ADMIN_PASSWORD);
      const ok = given.length === expected.length && crypto.timingSafeEqual(given, expected);
      if (!ok) {
        att.n += 1;
        if (att.n >= 5) { att.n = 0; att.until = Date.now() + 5 * 60 * 1000; }
        loginAttempts.set(ip, att);
        throw new AppError(401, 'Password salah');
      }
      loginAttempts.delete(ip);
      const token = crypto.randomBytes(24).toString('hex');
      sessions.set(token, Date.now() + config.ADMIN_SESSION_HOURS * 3600 * 1000);
      res.json({ token });
    } catch (err) { next(err); }
  });

  const requireAdmin = (req, res, next) => {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const exp = sessions.get(token);
    if (!exp || exp < Date.now()) {
      sessions.delete(token);
      return next(new AppError(401, 'Sesi admin tidak valid, silakan login kembali'));
    }
    return next();
  };

  api.post('/admin/logout', requireAdmin, (req, res) => {
    sessions.delete((req.get('authorization') || '').replace(/^Bearer\s+/i, ''));
    res.json({ ok: true });
  });
  api.get('/admin/summary', requireAdmin, wrap((req) => svc.adminSummary(req.query.date)));
  api.get('/admin/bookings', requireAdmin, wrap((req) => svc.adminListBookings(req.query)));
  api.post('/admin/bookings/:id/status', requireAdmin,
    wrap((req) => svc.adminSetStatus(req.params.id, req.body?.status, req.body?.payment_method)));
  api.get('/admin/bookings/:id/events', requireAdmin, wrap((req) => svc.adminBookingEvents(req.params.id)));
  api.get('/admin/tickets/:code', requireAdmin, wrap((req) => svc.adminTicket(req.params.code)));
  api.post('/admin/tickets/:code/checkin', requireAdmin, wrap((req) => svc.adminCheckIn(req.params.code)));
  api.get('/admin/notifications', requireAdmin, wrap((req) => svc.adminNotifications({ limit: req.query.limit, ref: req.query.ref })));
  api.get('/admin/fnb/orders', requireAdmin, wrap((req) => svc.adminFnbOrders(req.query)));
  api.post('/admin/fnb/orders/:id/status', requireAdmin,
    wrap((req) => svc.adminFnbSetStatus(req.params.id, req.body?.status, req.body?.payment_method)));
  api.get('/admin/fnb/menu', requireAdmin, wrap((req) => svc.adminFnbMenu(req.query.branch)));
  api.post('/admin/fnb/menu/:id', requireAdmin,
    wrap((req) => svc.adminFnbSetAvailability(req.params.id, req.body?.is_available)));

  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan' }));

  // ------------------------------------------------------------ static pages
  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
  app.use((req, res) => res.status(404).sendFile(path.join(__dirname, '..', 'public', '404.html')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: err.message, details: err.details });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Body JSON tidak valid' });
    console.error(err);
    return res.status(500).json({ error: 'Terjadi kesalahan pada server' });
  });

  app.locals.db = db;
  app.locals.services = svc;
  return app;
}

module.exports = { createApp };
