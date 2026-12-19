'use strict';
const path = require('node:path');
const express = require('express');
const config = require('./config');
const { openDatabase } = require('./db');
const { seed } = require('./seed');
const { createServices, AppError } = require('./services');
const { createBackOffice } = require('./backoffice');
const { createDemo } = require('./demo');
const { nowParts } = require('./time');

function createApp({
  dbFile = path.join(__dirname, '..', 'data', 'sipadel.db'),
  demoBookings = process.env.SEED_DEMO_BOOKINGS !== 'false',
  background = true,
  fetchImpl,
} = {}) {
  const db = openDatabase(dbFile);
  seed(db);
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
  // Back office: login per pengguna, hak akses per peran, data dibatasi per cabang.
  const bo = createBackOffice(db, svc);
  bo.ensureOwner();
  if (config.SEED_DEMO_USERS) bo.seedDemoUsers();
  if (demoBookings) {
    // Data contoh lengkap (booking, pembayaran, walk-in, restoran, refund, jurnal) yang terus berjalan.
    bo.accounting.seedDemoBooks(nowParts().date);
    bo.seedDemoCalendar(nowParts().date);
    const demo = createDemo(db, svc, bo);
    demo.fill();
    if (background) demo.startBackground();
    app.locals.demo = demo;
  }

  const tokenOf = (req) => (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  api.post('/admin/login', wrap((req) => {
    const r = bo.login(req.body?.username || 'admin', req.body?.password, req.ip || 'unknown');
    return { token: r.token, user: r.user, perms: r.user.perms };
  }));

  /** Middleware: sesi valid + (opsional) izin tertentu. Pengguna disimpan di req.user. */
  const auth = (...perms) => (req, res, next) => {
    const user = bo.authenticate(tokenOf(req));
    if (!user) return next(new AppError(401, 'Sesi admin tidak valid, silakan login kembali'));
    if (perms.length && !perms.some((p) => bo.can(user, p))) {
      return next(new AppError(403, `Peran ${user.role_label} tidak punya akses ke fitur ini`));
    }
    req.user = user;
    return next();
  };
  const own = (req, branchId) => {
    if (branchId === undefined || branchId === null) throw new AppError(404, 'Data tidak ditemukan');
    bo.assertBranch(req.user, branchId);
  };

  api.post('/admin/logout', auth(), (req, res) => { bo.logout(tokenOf(req)); res.json({ ok: true }); });
  api.get('/admin/me', auth(), wrap((req) => ({ user: req.user, perms: req.user.perms })));
  api.post('/admin/me/password', auth(), wrap((req) => bo.changeOwnPassword(req.user, req.body?.old_password, req.body?.new_password)));
  api.get('/admin/meta', auth(), wrap(() => bo.meta()));

  // Dashboard & operasional (dibatasi cabang pengguna)
  api.get('/admin/summary', auth('dashboard'), wrap((req) => bo.summary(req.user, req.query.date)));
  api.get('/admin/bookings', auth('bookings.view'), wrap((req) => svc.adminListBookings({ ...req.query, branch: bo.scopeSlug(req.user, req.query.branch) })));
  api.post('/admin/bookings/:id/status', auth('bookings.edit'), wrap((req) => {
    own(req, bo.branchOfBooking(req.params.id));
    const r = svc.adminSetStatus(req.params.id, req.body?.status, req.body?.payment_method);
    bo.audit(req.user, 'booking.status', r.code || `#${req.params.id}`, req.body?.status, bo.branchOfBooking(req.params.id));
    return r;
  }));
  api.get('/admin/bookings/:id/events', auth('bookings.view'), wrap((req) => {
    own(req, bo.branchOfBooking(req.params.id));
    return svc.adminBookingEvents(req.params.id);
  }));
  api.get('/admin/tickets/:code', auth('checkin'), wrap((req) => {
    if (req.user.branch_id) own(req, bo.branchOfBookingCode(req.params.code));
    return svc.adminTicket(req.params.code);
  }));
  api.post('/admin/tickets/:code/checkin', auth('checkin'), wrap((req) => {
    if (req.user.branch_id) own(req, bo.branchOfBookingCode(req.params.code));
    const r = svc.adminCheckIn(req.params.code);
    bo.audit(req.user, 'checkin', String(req.params.code).toUpperCase(), null, bo.branchOfBookingCode(req.params.code));
    return r;
  }));
  api.get('/admin/notifications', auth('wa'), wrap((req) => bo.notificationsFor(req.user, { limit: req.query.limit, ref: req.query.ref })));
  api.get('/admin/fnb/orders', auth('fnb'), wrap((req) => svc.adminFnbOrders({ ...req.query, branch: bo.scopeSlug(req.user, req.query.branch) })));
  api.post('/admin/fnb/orders/:id/status', auth('fnb'), wrap((req) => {
    own(req, bo.branchOfFnb(req.params.id));
    return svc.adminFnbSetStatus(req.params.id, req.body?.status, req.body?.payment_method);
  }));
  api.get('/admin/fnb/menu', auth('menu'), wrap((req) => svc.adminFnbMenu(bo.scopeSlug(req.user, req.query.branch) || req.query.branch)));
  api.post('/admin/fnb/menu/:id', auth('menu'), wrap((req) => {
    own(req, bo.branchOfMenuItem(req.params.id));
    return svc.adminFnbSetAvailability(req.params.id, req.body?.is_available);
  }));

  // Kalender & walk-in
  api.get('/admin/calendar/month', auth('calendar.view'), wrap((req) => bo.calendarMonth(req.user, req.query.branch, req.query.month)));
  api.get('/admin/calendar/day', auth('calendar.view'), wrap((req) => bo.calendarDay(req.user, req.query.branch, req.query.date)));
  api.get('/admin/calendar/days', auth('calendar.view'), wrap((req) => bo.listCalendarDays(req.user, req.query)));
  api.post('/admin/calendar/days', auth('calendar.edit'), (req, res, next) => {
    try { res.status(201).json(bo.addCalendarDay(req.user, req.body || {})); } catch (err) { next(err); }
  });
  api.delete('/admin/calendar/days/:id', auth('calendar.edit'), wrap((req) => bo.deleteCalendarDay(req.user, req.params.id)));
  api.post('/admin/walkin', auth('walkin'), (req, res, next) => {
    try { res.status(201).json(bo.walkin(req.user, req.body || {})); } catch (err) { next(err); }
  });

  // Blokir jadwal / maintenance
  api.get('/admin/blocks', auth('calendar.view', 'blocks'), wrap((req) => bo.listBlocks(req.user, req.query)));
  api.post('/admin/blocks', auth('blocks'), (req, res, next) => {
    try { res.status(201).json(bo.createBlock(req.user, req.body || {})); } catch (err) { next(err); }
  });
  api.delete('/admin/blocks/:id', auth('blocks'), wrap((req) => bo.deleteBlock(req.user, req.params.id)));

  // Master lapangan & tarif
  api.get('/admin/master', auth('master'), wrap((req) => bo.masterCourts(req.user, req.query.branch)));
  api.post('/admin/master/branch/:slug', auth('master'), wrap((req) => bo.saveBranchTariff(req.user, req.params.slug, req.body || {})));
  api.post('/admin/master/courts', auth('master'), (req, res, next) => {
    try { res.status(201).json(bo.createCourt(req.user, req.body || {})); } catch (err) { next(err); }
  });
  api.post('/admin/master/courts/:id', auth('master'), wrap((req) => bo.updateCourt(req.user, req.params.id, req.body || {})));
  api.post('/admin/master/coaches/:id', auth('master'), wrap((req) => bo.updateCoachRate(req.user, req.params.id, req.body || {})));
  api.post('/admin/master/equipment/:id', auth('master'), wrap((req) => bo.updateEquipment(req.user, req.params.id, req.body || {})));

  // Transaksi, status & refund
  api.get('/admin/transactions', auth('transactions.view'), wrap((req) => bo.listTransactions(req.user, req.query)));
  api.get('/admin/transactions/:type/:code', auth('transactions.view'), wrap((req) => bo.transactionDetail(req.user, req.params.type, req.params.code)));
  api.post('/admin/transactions/:type/:code/pay', auth('bookings.edit'),
    wrap((req) => bo.payTransaction(req.user, req.params.type, req.params.code, req.body?.method)));
  api.post('/admin/transactions/:type/:code/cancel', auth('bookings.edit'),
    wrap((req) => bo.cancelTransaction(req.user, req.params.type, req.params.code, req.body?.reason)));
  api.post('/admin/refunds', auth('transactions.refund'), (req, res, next) => {
    try { res.status(201).json(bo.createRefund(req.user, req.body || {})); } catch (err) { next(err); }
  });

  // Laporan pendapatan & okupansi
  api.get('/admin/reports/revenue', auth('reports'), wrap((req) => bo.revenueReport(req.user, req.query)));

  // Laporan keuangan (laba rugi, neraca, arus kas, neraca saldo, jurnal) per cabang & konsolidasi
  for (const [path, kind] of [['pnl', 'pnl'], ['balance-sheet', 'balance'], ['cash-flow', 'cashflow'], ['trial-balance', 'trial'], ['journals', 'journals']]) {
    api.get(`/admin/finance/${path}`, auth('finance.view'), wrap((req) => bo.financeReport(req.user, kind, req.query)));
  }
  api.post('/admin/finance/journals', auth('finance.journal'), (req, res, next) => {
    try { res.status(201).json(bo.createJournal(req.user, req.body || {})); } catch (err) { next(err); }
  });
  api.delete('/admin/finance/journals/:id', auth('finance.journal'), wrap((req) => bo.deleteJournal(req.user, req.params.id)));

  // Pengguna, peran & log aktivitas
  api.get('/admin/users', auth('users'), wrap(() => bo.listUsers()));
  api.post('/admin/users', auth('users'), (req, res, next) => {
    try { res.status(201).json(bo.createUser(req.user, req.body || {})); } catch (err) { next(err); }
  });
  api.post('/admin/users/:id', auth('users'), wrap((req) => bo.updateUser(req.user, req.params.id, req.body || {})));
  api.get('/admin/audit', auth('audit'), wrap((req) => bo.listAudit(req.user, req.query)));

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
  app.locals.backoffice = bo;
  return app;
}

module.exports = { createApp };
