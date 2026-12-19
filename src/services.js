'use strict';
const crypto = require('node:crypto');
const config = require('./config');
const { transaction } = require('./db');
const { nowParts, isValidDate, dayOfWeek, addDays, diffDays, hoursUntil } = require('./time');
const { AppError } = require('./errors');
const { createFnbServices } = require('./fnb');
const { createPayments } = require('./payments');
const { createNotifier } = require('./notify');
const { qrSvg } = require('./qr');
const { TIMEZONE } = require('./time');

const BLOCK_LABEL = { maintenance: 'maintenance', event: 'event', private: 'disewa privat', other: 'diblokir' };

/** Status yang "memakan" slot lapangan / pelatih / stok peralatan. */
const BLOCKING_STATUSES = "('pending','paid','completed')";

function createServices(db, { fetchImpl } = {}) {
  // ---------------------------------------------------------------- helpers
  const q = {
    branchBySlug: db.prepare('SELECT * FROM branches WHERE slug = ?'),
    branchById: db.prepare('SELECT * FROM branches WHERE id = ?'),
    courtsByBranch: db.prepare('SELECT * FROM courts WHERE branch_id = ? AND is_active = 1 ORDER BY id'),
    coachesByBranch: db.prepare('SELECT * FROM coaches WHERE branch_id = ? AND is_active = 1 ORDER BY price_per_hour DESC'),
    equipmentByBranch: db.prepare('SELECT * FROM equipment WHERE branch_id = ? ORDER BY category, price_per_session'),
    bookingsOnDate: db.prepare(`SELECT id, court_id, coach_id, start_hour, end_hour FROM bookings
      WHERE branch_id = ? AND date = ? AND status IN ${BLOCKING_STATUSES}`),
    courtConflict: db.prepare(`SELECT code FROM bookings WHERE court_id = ? AND date = ?
      AND status IN ${BLOCKING_STATUSES} AND start_hour < ? AND end_hour > ? AND id <> ? LIMIT 1`),
    coachConflict: db.prepare(`SELECT code FROM bookings WHERE coach_id = ? AND date = ?
      AND status IN ${BLOCKING_STATUSES} AND start_hour < ? AND end_hour > ? AND id <> ? LIMIT 1`),
    equipmentUsage: db.prepare(`SELECT be.equipment_id, b.start_hour, b.end_hour, be.qty
      FROM booking_equipment be JOIN bookings b ON b.id = be.booking_id
      WHERE b.branch_id = ? AND b.date = ? AND b.status IN ${BLOCKING_STATUSES}
        AND b.start_hour < ? AND b.end_hour > ? AND b.id <> ?`),
    expireOrders: db.prepare(`UPDATE orders SET status = 'expired'
      WHERE status = 'pending' AND created_at <= datetime('now', ?)`),
    expire: db.prepare(`UPDATE bookings SET status = 'expired'
      WHERE status = 'pending' AND (created_at <= datetime('now', ?)
        OR order_id IN (SELECT id FROM orders WHERE status IN ('expired','cancelled')))`),
    // Pesanan F&B "antar ke lapangan" yang belum diproses ikut batal bila booking-nya batal/hangus.
    dayFlags: db.prepare(`SELECT kind, note FROM calendar_days WHERE date = ? AND (branch_id IS NULL OR branch_id = ?)
      ORDER BY kind = 'closed' DESC`),
    courtBlock: db.prepare(`SELECT kind, reason, start_hour, end_hour FROM court_blocks
      WHERE (court_id = ? OR (court_id IS NULL AND branch_id = ?)) AND date = ? AND start_hour < ? AND end_hour > ? LIMIT 1`),
    blocksOnDate: db.prepare('SELECT * FROM court_blocks WHERE branch_id = ? AND date = ?'),
    cancelOrphanFnb: db.prepare(`UPDATE fnb_orders SET status = 'cancelled', cancelled_at = datetime('now'),
      updated_at = datetime('now')
      WHERE status = 'received' AND booking_id IN (SELECT id FROM bookings WHERE status IN ('cancelled','expired'))`),
  };

  // Fungsi di bawah dideklarasikan dengan `function`, jadi sudah bisa dipakai di sini (hoisting).
  // eslint-disable-next-line no-use-before-define
  const fnb = createFnbServices(db, { getBranch, normalizePhone, expireStaleBookings });
  const notifier = createNotifier(db, config, { fetchImpl });
  // eslint-disable-next-line no-use-before-define
  const payments = createPayments(db, { cfg: config, onPaid, fetchImpl });

  function expireStaleBookings() {
    q.expireOrders.run(`-${config.HOLD_MINUTES} minutes`);
    q.expire.run(`-${config.HOLD_MINUTES} minutes`);
    q.cancelOrphanFnb.run();
    payments.expireStale();
  }

  function getBranch(slugOrId) {
    const b = /^\d+$/.test(String(slugOrId))
      ? q.branchById.get(Number(slugOrId))
      : q.branchBySlug.get(String(slugOrId));
    if (!b) throw new AppError(404, 'Cabang tidak ditemukan');
    return b;
  }

  /** Status hari di kalender operasional cabang: { closed, holiday, note }. */
  function dayStatus(branchId, date) {
    const rows = q.dayFlags.all(date, branchId);
    const closed = rows.find((r) => r.kind === 'closed');
    const holiday = rows.find((r) => r.kind === 'holiday');
    return { closed: !!closed, holiday: !!holiday, note: (closed || holiday || {}).note || null };
  }

  /** Jam peak: mulai jam peak cabang, akhir pekan (bila diaktifkan), dan seharian di hari libur. */
  function isPeak(date, hour, branch) {
    const b = branch && typeof branch === 'object' ? branch : (branch ? q.branchById.get(Number(branch)) : null);
    const peakStart = b && b.peak_start_hour != null ? b.peak_start_hour : config.PEAK_START_HOUR;
    const weekend = b ? b.weekend_peak !== 0 : true;
    const dow = dayOfWeek(date);
    if (weekend && (dow === 0 || dow === 6)) return true;
    if (hour >= peakStart) return true;
    return b ? dayStatus(b.id, date).holiday : false;
  }

  function courtPrice(court, date, start, end) {
    const branch = q.branchById.get(court.branch_id);
    let total = 0;
    for (let h = start; h < end; h++) total += isPeak(date, h, branch) ? court.peak_price_per_hour : court.price_per_hour;
    return total;
  }

  function courtBlocked(court, date, start, end) {
    return q.courtBlock.get(court.id, court.branch_id, date, end, start) || null;
  }

  function coachWorks(coach, date, start, end) {
    const days = coach.work_days.split(',').map(Number);
    return days.includes(dayOfWeek(date)) && start >= coach.work_start && end <= coach.work_end;
  }

  /**
   * Stok peralatan tersedia di rentang [start, end). Karena peminjaman bisa saling
   * tumpang-tindih sebagian, ambil pemakaian tertinggi per jam.
   */
  function equipmentAvailability(branchId, date, start, end, excludeId = -1) {
    const items = q.equipmentByBranch.all(branchId);
    const usage = q.equipmentUsage.all(branchId, date, end, start, excludeId);
    return items.map((item) => {
      let peakUsed = 0;
      for (let h = start; h < end; h++) {
        let used = 0;
        for (const u of usage) {
          if (u.equipment_id === item.id && u.start_hour <= h && u.end_hour > h) used += u.qty;
        }
        peakUsed = Math.max(peakUsed, used);
      }
      return { ...item, available: Math.max(0, item.stock - peakUsed) };
    });
  }

  // --------------------------------------------------------- validation
  function validateSlot(branch, date, start, end, opts = {}) {
    const errors = [];
    if (!isValidDate(date)) {
      errors.push('Tanggal tidak valid (format YYYY-MM-DD)');
      throw new AppError(400, 'Data booking tidak valid', errors);
    }
    const today = nowParts().date;
    const ahead = diffDays(today, date);
    if (ahead < 0) errors.push('Tanggal sudah lewat');
    if (ahead > config.BOOKING_WINDOW_DAYS) errors.push(`Booking maksimal ${config.BOOKING_WINDOW_DAYS} hari ke depan`);
    if (!Number.isInteger(start) || !Number.isInteger(end)) errors.push('Jam mulai/selesai harus berupa jam bulat');
    else {
      const dur = end - start;
      if (dur < config.MIN_DURATION || dur > config.MAX_DURATION) {
        errors.push(`Durasi harus ${config.MIN_DURATION}–${config.MAX_DURATION} jam`);
      }
      if (start < branch.open_hour || end > branch.close_hour) {
        errors.push(`Jam operasional ${branch.name}: ${pad(branch.open_hour)}.00–${pad(branch.close_hour)}.00`);
      }
      // Walk-in di kasir boleh memakai jam yang sedang berjalan.
      if (ahead === 0 && hoursUntil(date, start) <= (opts.walkin ? -1 : 0)) errors.push('Jam mulai sudah lewat');
      const day = dayStatus(branch.id, date);
      if (day.closed) errors.push(`${branch.name} tutup pada tanggal ini${day.note ? ` (${day.note})` : ''}`);
    }
    if (errors.length) throw new AppError(400, 'Data booking tidak valid', errors);
  }

  function normalizePhone(raw) {
    const p = String(raw || '').replace(/[\s\-().]/g, '');
    if (!/^(\+62|62|0)8\d{7,12}$/.test(p)) return null;
    return p.replace(/^(\+62|62)/, '0');
  }

  function generateCode(date) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.randomBytes(5);
    let rnd = '';
    for (const b of bytes) rnd += alphabet[b % alphabet.length];
    return `SP${date.slice(2).replace(/-/g, '')}${rnd}`;
  }

  // ------------------------------------------------------------ queries
  function listBranches() {
    const branches = db.prepare('SELECT * FROM branches ORDER BY id').all();
    const courtStats = db.prepare(`SELECT branch_id, COUNT(*) n, MIN(price_per_hour) min_price,
      SUM(type='indoor') indoor, SUM(type='outdoor') outdoor FROM courts WHERE is_active = 1 GROUP BY branch_id`).all();
    const coachStats = db.prepare('SELECT branch_id, COUNT(*) n FROM coaches WHERE is_active = 1 GROUP BY branch_id').all();
    const restos = db.prepare('SELECT branch_id, name FROM restaurants').all();
    return branches.map((b) => {
      const c = courtStats.find((s) => s.branch_id === b.id) || {};
      return {
        ...b,
        court_count: c.n || 0,
        indoor_count: c.indoor || 0,
        outdoor_count: c.outdoor || 0,
        min_price: c.min_price || 0,
        coach_count: (coachStats.find((s) => s.branch_id === b.id) || {}).n || 0,
        restaurant_name: (restos.find((r) => r.branch_id === b.id) || {}).name || null,
      };
    });
  }

  function branchDetail(slug) {
    const b = getBranch(slug);
    const restaurant = db.prepare('SELECT * FROM restaurants WHERE branch_id = ?').get(b.id) || null;
    if (restaurant) {
      restaurant.menu = db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? ORDER BY id').all(restaurant.id);
    }
    return {
      ...b,
      courts: q.courtsByBranch.all(b.id),
      facilities: db.prepare('SELECT * FROM facilities WHERE branch_id = ? ORDER BY id').all(b.id),
      restaurant,
      equipment: q.equipmentByBranch.all(b.id),
      coaches: q.coachesByBranch.all(b.id).map(publicCoach),
    };
  }

  function publicCoach(c) {
    return { ...c, work_days: c.work_days.split(',').map(Number) };
  }

  function schedule(slug, date) {
    const b = getBranch(slug);
    if (!isValidDate(date)) throw new AppError(400, 'Tanggal tidak valid (format YYYY-MM-DD)');
    expireStaleBookings();
    const bookings = q.bookingsOnDate.all(b.id, date);
    const hours = [];
    for (let h = b.open_hour; h < b.close_hour; h++) hours.push(h);
    const now = nowParts();
    const pastDay = diffDays(now.date, date) < 0;
    const isPast = (h) => pastDay || (date === now.date && hoursUntil(date, h) <= 0);

    const day = dayStatus(b.id, date);
    const blocks = q.blocksOnDate.all(b.id, date);
    const peakHours = new Set(hours.filter((h) => isPeak(date, h, b)));
    const courts = q.courtsByBranch.all(b.id).map((c) => ({
      id: c.id, name: c.name, type: c.type,
      price_per_hour: c.price_per_hour, peak_price_per_hour: c.peak_price_per_hour,
      slots: hours.map((h) => {
        const taken = bookings.some((bk) => bk.court_id === c.id && bk.start_hour <= h && bk.end_hour > h);
        const blk = blocks.find((x) => (x.court_id === c.id || x.court_id == null) && x.start_hour <= h && x.end_hour > h);
        let status = 'available';
        if (taken) status = 'booked';
        else if (day.closed) status = 'closed';
        else if (blk) status = 'blocked';
        else if (isPast(h)) status = 'past';
        const slot = {
          hour: h,
          status,
          peak: peakHours.has(h),
          price: peakHours.has(h) ? c.peak_price_per_hour : c.price_per_hour,
        };
        if (blk && !taken) slot.note = BLOCK_LABEL[blk.kind] || 'diblokir';
        return slot;
      }),
    }));

    const coaches = q.coachesByBranch.all(b.id).map((c) => ({
      id: c.id, name: c.name, level: c.level, price_per_hour: c.price_per_hour,
      slots: hours.map((h) => {
        let status = 'available';
        if (day.closed || !coachWorks(c, date, h, h + 1)) status = 'off';
        else if (bookings.some((bk) => bk.coach_id === c.id && bk.start_hour <= h && bk.end_hour > h)) status = 'booked';
        else if (isPast(h)) status = 'past';
        return { hour: h, status };
      }),
    }));

    const totalSlots = courts.length * hours.length;
    const booked = courts.reduce((n, c) => n + c.slots.filter((s) => s.status === 'booked').length, 0);
    return {
      branch: { id: b.id, slug: b.slug, name: b.name, open_hour: b.open_hour, close_hour: b.close_hour },
      date, hours, courts, coaches,
      day: { closed: day.closed, holiday: day.holiday, note: day.note },
      occupancy: totalSlots ? Math.round((booked / totalSlots) * 100) : 0,
      // Sidik jari isi jadwal: klien yang memantau cukup menggambar ulang bila nilainya berubah.
      rev: crypto.createHash('sha1').update(JSON.stringify([now.date, now.hour, bookings, blocks.map((x) => x.id), day])).digest('hex').slice(0, 12),
      server_time: new Date().toISOString(),
    };
  }

  function listEquipment(slug, date, start, end) {
    const b = getBranch(slug);
    if (date && Number.isInteger(start) && Number.isInteger(end)) {
      if (!isValidDate(date) || end <= start) throw new AppError(400, 'Parameter tanggal/jam tidak valid');
      expireStaleBookings();
      return equipmentAvailability(b.id, date, start, end);
    }
    return q.equipmentByBranch.all(b.id);
  }

  function listCoaches({ branch, date, start, end } = {}) {
    const rows = branch
      ? q.coachesByBranch.all(getBranch(branch).id)
      : db.prepare('SELECT * FROM coaches WHERE is_active = 1 ORDER BY branch_id, price_per_hour DESC').all();
    const branchMap = new Map(db.prepare('SELECT id, slug, name FROM branches').all().map((r) => [r.id, r]));
    const checkSlot = date && Number.isInteger(start) && Number.isInteger(end);
    if (checkSlot && (!isValidDate(date) || end <= start)) throw new AppError(400, 'Parameter tanggal/jam tidak valid');
    if (checkSlot) expireStaleBookings();
    return rows.map((c) => {
      const out = { ...publicCoach(c), branch: branchMap.get(c.branch_id) };
      if (checkSlot) {
        out.available = coachWorks(c, date, start, end) && !q.coachConflict.get(c.id, date, end, start, -1);
      }
      return out;
    });
  }

  // ------------------------------------------------------------- quote
  /**
   * Hitung rincian harga & validasi ketersediaan. Dipakai untuk preview (quote)
   * maupun saat membuat booking (di dalam transaksi).
   */
  function buildOrder(input, excludeId = -1, opts = {}) {
    const branch = getBranch(input.branch);
    const date = String(input.date || '');
    const start = Number(input.start_hour);
    const end = Number(input.end_hour);
    validateSlot(branch, date, start, end, opts);

    const errors = [];
    const lines = [];
    let court = null;
    let coach = null;
    let courtAmount = 0;
    let coachAmount = 0;
    let equipmentAmount = 0;
    const equipmentLines = [];

    if (input.court_id) {
      court = db.prepare('SELECT * FROM courts WHERE id = ? AND branch_id = ? AND is_active = 1')
        .get(Number(input.court_id), branch.id);
      if (!court) errors.push('Lapangan tidak ditemukan di cabang ini');
      else if (q.courtConflict.get(court.id, date, end, start, excludeId)) {
        errors.push(`${court.name} sudah dibooking pada jam tersebut`);
      } else if (courtBlocked(court, date, start, end)) {
        const blk = courtBlocked(court, date, start, end);
        errors.push(`${court.name} tidak tersedia ${pad(blk.start_hour)}.00–${pad(blk.end_hour)}.00 (${BLOCK_LABEL[blk.kind] || 'diblokir'}${blk.reason ? `: ${blk.reason}` : ''})`);
      } else {
        courtAmount = courtPrice(court, date, start, end);
        lines.push({ type: 'court', label: `Sewa ${court.name} (${end - start} jam)`, amount: courtAmount });
      }
    }

    if (input.coach_id) {
      coach = db.prepare('SELECT * FROM coaches WHERE id = ? AND branch_id = ? AND is_active = 1')
        .get(Number(input.coach_id), branch.id);
      if (!coach) errors.push('Pelatih tidak ditemukan di cabang ini');
      else if (!coachWorks(coach, date, start, end)) {
        errors.push(`${coach.name} tidak bertugas pada hari/jam tersebut (jam kerja ${pad(coach.work_start)}.00–${pad(coach.work_end)}.00)`);
      } else if (q.coachConflict.get(coach.id, date, end, start, excludeId)) {
        errors.push(`${coach.name} sudah dipesan pada jam tersebut`);
      } else {
        coachAmount = coach.price_per_hour * (end - start);
        lines.push({ type: 'coach', label: `Pelatih ${coach.name} (${end - start} jam)`, amount: coachAmount });
      }
    }

    const wanted = (Array.isArray(input.equipment) ? input.equipment : [])
      .map((e) => ({ id: Number(e.id ?? e.equipment_id), qty: Number(e.qty) }))
      .filter((e) => e.id && e.qty > 0);
    if (wanted.length) {
      const avail = equipmentAvailability(branch.id, date, start, end, excludeId);
      const seen = new Set();
      for (const w of wanted) {
        if (seen.has(w.id)) { errors.push('Peralatan yang sama tercantum dua kali'); continue; }
        seen.add(w.id);
        const item = avail.find((a) => a.id === w.id);
        if (!item) { errors.push('Peralatan tidak ditemukan di cabang ini'); continue; }
        if (!Number.isInteger(w.qty) || w.qty > 20) { errors.push(`Jumlah ${item.name} tidak valid`); continue; }
        if (w.qty > item.available) {
          errors.push(`Stok ${item.name} tidak cukup (tersedia ${item.available})`);
          continue;
        }
        const subtotal = item.price_per_session * w.qty;
        equipmentAmount += subtotal;
        equipmentLines.push({ equipment_id: item.id, name: item.name, qty: w.qty, unit_price: item.price_per_session, subtotal });
        lines.push({ type: 'equipment', label: `${item.name} × ${w.qty}`, amount: subtotal });
      }
    }

    if (!court && !coach && !equipmentLines.length && !errors.length) {
      errors.push('Pilih minimal satu: lapangan, pelatih, atau peralatan');
    }
    if (errors.length) throw new AppError(409, 'Booking tidak dapat diproses', errors);

    return {
      branch, date, start, end, court, coach,
      courtAmount, coachAmount, equipmentAmount, equipmentLines, lines,
      total: courtAmount + coachAmount + equipmentAmount,
    };
  }

  function quote(input) {
    expireStaleBookings();
    const o = buildOrder(input);
    return {
      branch: o.branch.name, date: o.date, start_hour: o.start, end_hour: o.end,
      lines: o.lines, total: o.total,
    };
  }

  // ------------------------------------------------------------ booking
  const DAY_NAMES = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const METHOD_LABEL = {
    qris: 'QRIS', va_bca: 'VA BCA', va_bni: 'VA BNI', va_bri: 'VA BRI', va_mandiri: 'VA Mandiri', va_permata: 'VA Permata', kasir: 'Kasir',
  };

  function fmtDay(date) {
    const d = new Date(`${date}T00:00:00Z`);
    return `${DAY_NAMES[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  }
  function fmtClock(utc) {
    return new Date(`${String(utc).replace(' ', 'T')}Z`)
      .toLocaleTimeString('id-ID', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function rupiah(n) { return `Rp${Number(n || 0).toLocaleString('id-ID')}`; }
  function token() { return crypto.randomBytes(12).toString('base64url'); }
  function safeEq(a, b) {
    const x = Buffer.from(String(a || ''));
    const y = Buffer.from(String(b || ''));
    return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
  }
  function holdDeadline(createdAt) {
    return db.prepare('SELECT datetime(?, ?) AS t').get(createdAt, `+${config.HOLD_MINUTES} minutes`).t;
  }
  function ticketUrl(b) { return `${config.APP_BASE_URL}/tiket?code=${b.code}&t=${b.ticket_token}`; }
  function orderUrl(o) { return `${config.APP_BASE_URL}/pesanan?code=${o.code}&t=${o.access_token}`; }
  function slotLabel(b) {
    return `${b.branch_name} · ${b.court_name || 'Tanpa lapangan'} · ${fmtDay(b.date)} · ${pad(b.start_hour)}.00–${pad(b.end_hour)}.00`;
  }
  function logEvent(bookingId, action, detail) {
    db.prepare('INSERT INTO booking_events (booking_id, action, detail) VALUES (?,?,?)').run(bookingId, action, detail || null);
  }

  function validateCustomer(input) {
    const name = String(input.customer_name || '').trim();
    const phone = normalizePhone(input.customer_phone);
    const email = String(input.customer_email || '').trim();
    const errors = [];
    if (name.length < 2 || name.length > 80) errors.push('Nama pemesan wajib diisi (2–80 karakter)');
    if (!phone) errors.push('Nomor HP tidak valid (contoh: 081234567890)');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Format email tidak valid');
    if (errors.length) throw new AppError(400, 'Data pemesan tidak valid', errors);
    return { name, phone, email: email || null };
  }

  function generateOrderCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code;
    do {
      let rnd = '';
      for (const b of crypto.randomBytes(5)) rnd += alphabet[b % alphabet.length];
      code = `OR${nowParts().date.slice(2).replace(/-/g, '')}${rnd}`;
    } while (db.prepare('SELECT 1 FROM orders WHERE code = ?').get(code));
    return code;
  }

  function insertBooking(o, item, customer, orderId) {
    const players = item.players ? Number(item.players) : 4;
    if (!Number.isInteger(players) || players < 1 || players > 8) throw new AppError(400, 'Jumlah pemain 1–8 orang');
    let code;
    do { code = generateCode(o.date); } while (db.prepare('SELECT 1 FROM bookings WHERE code = ?').get(code));
    const info = db.prepare(`INSERT INTO bookings
      (code, branch_id, court_id, coach_id, date, start_hour, end_hour, customer_name, customer_phone,
       customer_email, players, notes, related_code, court_amount, coach_amount, equipment_amount, total_amount,
       order_id, ticket_token)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      code, o.branch.id, o.court ? o.court.id : null, o.coach ? o.coach.id : null,
      o.date, o.start, o.end, customer.name, customer.phone, customer.email, players,
      String(item.notes || '').slice(0, 500) || null,
      String(item.related_code || '').trim().toUpperCase().slice(0, 20) || null,
      o.courtAmount, o.coachAmount, o.equipmentAmount, o.total, orderId, token(),
    );
    const bookingId = Number(info.lastInsertRowid);
    const insEq = db.prepare(`INSERT INTO booking_equipment (booking_id, equipment_id, qty, unit_price, subtotal)
      VALUES (?,?,?,?,?)`);
    for (const e of o.equipmentLines) insEq.run(bookingId, e.equipment_id, e.qty, e.unit_price, e.subtotal);
    return bookingId;
  }

  /**
   * Hitung & validasi seluruh isi keranjang. Item diproses berurutan di dalam satu transaksi
   * sehingga bentrok antar item (lapangan/pelatih/stok alat yang sama) ikut terdeteksi.
   * commit=false → selalu di-rollback (untuk preview harga).
   */
  function processCart(items, customer, commit, opts = {}) {
    if (!Array.isArray(items) || !items.length) throw new AppError(400, 'Keranjang masih kosong');
    if (items.length > config.CART_MAX_ITEMS) throw new AppError(400, `Maksimal ${config.CART_MAX_ITEMS} slot dalam satu pesanan`);
    expireStaleBookings();
    db.exec('BEGIN IMMEDIATE');
    try {
      let orderId = null;
      if (commit) {
        orderId = Number(db.prepare(`INSERT INTO orders (code, access_token, customer_name, customer_phone, customer_email, total_amount, source, created_by)
          VALUES (?,?,?,?,?,0,?,?)`).run(generateOrderCode(), token(), customer.name, customer.phone, customer.email,
          opts.walkin ? 'walkin' : 'online', opts.userId || null).lastInsertRowid);
      }
      const results = [];
      let total = 0;
      items.forEach((item, index) => {
        try {
          const o = buildOrder(item || {}, -1, opts);
          const bookingId = insertBooking(o, item, customer, orderId);
          total += o.total;
          results.push({
            index, ok: true, booking_id: bookingId,
            branch: o.branch.slug, branch_name: o.branch.name, date: o.date, start_hour: o.start, end_hour: o.end,
            court_id: o.court ? o.court.id : null, court_name: o.court ? o.court.name : null,
            coach_id: o.coach ? o.coach.id : null, coach_name: o.coach ? o.coach.name : null,
            lines: o.lines, total: o.total,
          });
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          results.push({ index, ok: false, error: err.message, details: err.details || [], status: err.status, err });
        }
      });
      const ok = results.every((r) => r.ok);
      if (!commit || !ok) {
        db.exec('ROLLBACK');
        return { ok, results, total };
      }
      db.prepare('UPDATE orders SET total_amount = ? WHERE id = ?').run(total, orderId);
      db.exec('COMMIT');
      return { ok, results, total, orderId };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function quoteCart(input) {
    const r = processCart(input.items, { name: '-', phone: '-', email: null }, false);
    return {
      ok: r.ok,
      total: r.results.filter((x) => x.ok).reduce((s, x) => s + x.total, 0),
      items: r.results.map(({ err: _e, booking_id: _b, ...rest }) => rest),
    };
  }

  function createOrder(input) {
    const customer = validateCustomer(input);
    const r = processCart(input.items, customer, true);
    if (!r.ok) {
      const bad = r.results.filter((x) => !x.ok);
      if (input.items.length === 1) throw bad[0].err;
      throw new AppError(409, 'Sebagian slot di keranjang tidak tersedia', bad.flatMap((x) =>
        (x.details.length ? x.details : [x.error]).map((d) => `Slot ${x.index + 1}: ${d}`)));
    }
    const order = getOrderRow(r.orderId);
    notifyOrderCreated(order);
    return orderView(order);
  }

  /** Booking satu slot (API lama) = pesanan berisi satu item. */
  function createBooking(input) {
    const customer = validateCustomer(input);
    const order = createOrderInternal(input, customer);
    return getBookingById(db.prepare('SELECT id FROM bookings WHERE order_id = ? ORDER BY id LIMIT 1').get(order.id).id);
  }
  function createOrderInternal(item, customer) {
    const r = processCart([item], customer, true);
    if (!r.ok) throw r.results[0].err;
    const order = getOrderRow(r.orderId);
    notifyOrderCreated(order);
    return order;
  }

  function getOrderRow(id) {
    return db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  }

  function ensureTicketToken(b) {
    if (b.ticket_token) return b.ticket_token;
    const t = token();
    db.prepare('UPDATE bookings SET ticket_token = ? WHERE id = ? AND ticket_token IS NULL').run(t, b.id);
    return db.prepare('SELECT ticket_token FROM bookings WHERE id = ?').get(b.id).ticket_token;
  }

  function getBookingById(id) {
    const b = db.prepare(`SELECT b.*, br.name AS branch_name, br.slug AS branch_slug, br.address AS branch_address,
        br.whatsapp AS branch_whatsapp, br.maps_url AS branch_maps_url, c.name AS court_name, c.type AS court_type,
        co.name AS coach_name, o.code AS order_code, o.access_token AS order_token
      FROM bookings b
      JOIN branches br ON br.id = b.branch_id
      LEFT JOIN courts c ON c.id = b.court_id
      LEFT JOIN coaches co ON co.id = b.coach_id
      LEFT JOIN orders o ON o.id = b.order_id
      WHERE b.id = ?`).get(id);
    if (!b) return null;
    b.ticket_token = ensureTicketToken(b);
    b.equipment = db.prepare(`SELECT be.equipment_id, be.qty, be.unit_price, be.subtotal, e.name, e.icon
      FROM booking_equipment be JOIN equipment e ON e.id = be.equipment_id WHERE be.booking_id = ?`).all(id);
    if (b.status === 'pending') b.expires_at = holdDeadline(b.created_at);
    b.fnb_orders = fnb.fnbOrdersForBooking(id);
    const paidLike = ['paid', 'completed'].includes(b.status);
    b.ticket_url = paidLike ? `/tiket?code=${b.code}&t=${b.ticket_token}` : null;
    b.order_url = b.order_code ? `/pesanan?code=${b.order_code}&t=${b.order_token}` : null;
    b.reschedule = rescheduleEligibility(b);
    if (!paidLike) delete b.ticket_token;
    delete b.order_token;
    return b;
  }

  function rescheduleEligibility(b) {
    if (b.status !== 'paid') return { allowed: false, reason: 'Hanya booking lunas yang bisa di-reschedule' };
    if (b.checked_in_at) return { allowed: false, reason: 'Sudah check-in' };
    if (b.reschedule_count >= config.RESCHEDULE_MAX) {
      return { allowed: false, reason: `Sudah di-reschedule ${b.reschedule_count}× (maksimal ${config.RESCHEDULE_MAX}×)` };
    }
    if (hoursUntil(b.date, b.start_hour) < config.RESCHEDULE_MIN_HOURS) {
      return { allowed: false, reason: `Reschedule paling lambat ${config.RESCHEDULE_MIN_HOURS} jam sebelum jadwal main` };
    }
    return { allowed: true, min_hours: config.RESCHEDULE_MIN_HOURS, remaining: config.RESCHEDULE_MAX - b.reschedule_count };
  }

  function orderView(o) {
    const ids = db.prepare('SELECT id FROM bookings WHERE order_id = ? ORDER BY date, start_hour, id').all(o.id);
    const bookings = ids.map((r) => getBookingById(r.id));
    const pay = payments.latestFor('order', o.id);
    return {
      code: o.code,
      access_token: o.access_token,
      status: o.status,
      customer_name: o.customer_name,
      customer_phone: o.customer_phone,
      customer_email: o.customer_email,
      total_amount: o.total_amount,
      payment_method: o.payment_method,
      created_at: o.created_at,
      paid_at: o.paid_at,
      note: o.note,
      expires_at: o.status === 'pending' ? holdDeadline(o.created_at) : null,
      url: `/pesanan?code=${o.code}&t=${o.access_token}`,
      bookings,
      payment: pay && (pay.status === 'pending' || pay.status === 'paid') ? payments.view(pay) : null,
    };
  }

  /** Akses pesanan dengan kode + (no. HP atau token dari tautan). */
  function findOrderRow(code, auth = {}) {
    expireStaleBookings();
    const o = db.prepare('SELECT * FROM orders WHERE code = ?').get(String(code || '').trim().toUpperCase());
    const p = normalizePhone(auth.phone);
    const ok = o && ((auth.t && safeEq(o.access_token, auth.t)) || (p && o.customer_phone === p));
    if (!ok) throw new AppError(404, 'Pesanan tidak ditemukan. Periksa kode pesanan dan nomor HP.');
    return o;
  }
  function getOrder(code, auth) { return orderView(findOrderRow(code, auth)); }

  function findBooking(code, phone, t) {
    expireStaleBookings();
    const row = db.prepare(`SELECT b.id, b.customer_phone, b.ticket_token, o.access_token
      FROM bookings b LEFT JOIN orders o ON o.id = b.order_id WHERE b.code = ?`).get(String(code || '').trim().toUpperCase());
    const p = normalizePhone(phone);
    // Pesan error disamakan supaya kode booking orang lain tidak bisa ditebak.
    const ok = row && ((p && row.customer_phone === p) || (t && (safeEq(row.ticket_token, t) || safeEq(row.access_token, t))));
    if (!ok) throw new AppError(404, 'Booking tidak ditemukan. Periksa kode booking dan nomor HP.');
    return getBookingById(row.id);
  }

  // ---------------------------------------------------------- pembayaran
  /** Tentukan pesanan yang dibayar dari kode OR… / SP… / FB…. */
  function resolvePayable(code, auth) {
    const c = String(code || '').trim().toUpperCase();
    if (c.startsWith('FB')) {
      const f = fnb.fnbFindOrder(c, auth.phone);
      if (f.status === 'cancelled') throw new AppError(409, 'Pesanan sudah dibatalkan');
      return {
        type: 'fnb', id: f.id, code: f.code, amount: f.total, paid: f.payment_status === 'paid', payable: f.payment_status === 'unpaid',
        expiresAt: db.prepare("SELECT datetime('now', '+30 minutes') AS t").get().t,
        customer: { name: f.customer_name, phone: f.customer_phone, email: null },
      };
    }
    let order;
    if (c.startsWith('SP')) {
      const b = findBooking(c, auth.phone, auth.t);
      if (!b.order_id) throw new AppError(409, 'Booking ini tidak memiliki tagihan online');
      order = getOrderRow(b.order_id);
    } else {
      order = findOrderRow(c, auth);
    }
    return {
      type: 'order', id: order.id, code: order.code, amount: order.total_amount, paid: order.status === 'paid',
      payable: order.status === 'pending', status: order.status, expiresAt: holdDeadline(order.created_at),
      customer: { name: order.customer_name, phone: order.customer_phone, email: order.customer_email },
    };
  }

  async function startPayment(code, auth, method) {
    const ref = resolvePayable(code, auth);
    if (!ref.payable) {
      throw new AppError(409, ref.paid ? 'Pesanan sudah dibayar' : `Pesanan berstatus "${ref.status}", tidak dapat dibayar`);
    }
    const p = await payments.start(ref.type, ref, method);
    return { ref: ref.code, paid: false, payment: payments.view(p) };
  }

  async function paymentStatus(code, auth) {
    let ref = resolvePayable(code, auth);
    let p = payments.pendingFor(ref.type, ref.id) || payments.latestFor(ref.type, ref.id);
    if (p && p.status === 'pending') {
      p = await payments.refresh(p);
      ref = resolvePayable(code, auth);
    }
    return { ref: ref.code, paid: ref.paid, status: ref.status || (ref.paid ? 'paid' : 'unpaid'), payment: payments.view(p) };
  }

  function simulatePayment(code, auth) {
    const ref = resolvePayable(code, auth);
    payments.simulate(payments.pendingFor(ref.type, ref.id));
    return paymentStatus(code, auth);
  }

  /** Dipanggil (di dalam transaksi) ketika tagihan dinyatakan lunas oleh gateway/kasir. */
  function onPaid(payment) {
    if (payment.ref_type === 'fnb') {
      db.prepare(`UPDATE fnb_orders SET payment_status = 'paid', payment_method = ?, paid_at = datetime('now'),
        updated_at = datetime('now') WHERE id = ? AND payment_status = 'unpaid'`).run(payment.method, payment.ref_id);
      return;
    }
    const order = getOrderRow(payment.ref_id);
    if (!order || order.status === 'paid') return;
    const bookings = db.prepare('SELECT * FROM bookings WHERE order_id = ?').all(order.id);
    if (order.status !== 'pending') {
      // Pembayaran masuk setelah pesanan kedaluwarsa/dibatalkan: aktifkan lagi bila slotnya masih kosong.
      const clash = bookings.some((b) =>
        (b.court_id && q.courtConflict.get(b.court_id, b.date, b.end_hour, b.start_hour, b.id))
        || (b.coach_id && q.coachConflict.get(b.coach_id, b.date, b.end_hour, b.start_hour, b.id))
        || (b.court_id && q.courtBlock.get(b.court_id, b.branch_id, b.date, b.end_hour, b.start_hour))
        || hoursUntil(b.date, b.end_hour) <= 0);
      if (clash || order.status === 'cancelled') {
        const note = `Pembayaran ${rupiah(payment.amount)} diterima setelah pesanan ${order.status === 'cancelled' ? 'dibatalkan' : 'kedaluwarsa'} dan slot tidak bisa dipulihkan — perlu refund.`;
        db.prepare('UPDATE orders SET note = ? WHERE id = ?').run(note, order.id);
        for (const b of bookings) logEvent(b.id, 'refund_needed', note);
        notifier.queue('refund_needed', order.customer_phone,
          `Halo ${order.customer_name}, pembayaran pesanan *${order.code}* sebesar ${rupiah(payment.amount)} sudah kami terima, namun slot sudah tidak tersedia karena batas waktu pembayaran terlewat. Tim kami akan menghubungi Anda untuk pengembalian dana.`,
          order.code);
        return;
      }
    }
    db.prepare(`UPDATE orders SET status = 'paid', payment_method = ?, paid_at = datetime('now') WHERE id = ?`)
      .run(payment.method, order.id);
    db.prepare(`UPDATE bookings SET status = 'paid', payment_method = ?, paid_at = datetime('now')
      WHERE order_id = ? AND status IN ('pending','expired')`).run(payment.method, order.id);
    for (const b of bookings) logEvent(b.id, 'paid', `${METHOD_LABEL[payment.method] || payment.method} · ${payment.external_id}`);
    notifyOrderPaid(getOrderRow(order.id));
  }

  async function payBooking(code, phone, method) {
    if (!config.PAYMENT_SIMULATION) throw new AppError(403, 'Gunakan halaman pembayaran untuk membayar via QRIS / Virtual Account');
    const b = findBooking(code, phone);
    if (b.status !== 'pending') throw new AppError(409, `Booking berstatus "${b.status}", tidak dapat dibayar`);
    await startPayment(code, { phone }, method);
    await simulatePayment(code, { phone });
    return getBookingById(b.id);
  }

  async function fnbPayOrder(code, phone, method) {
    if (!config.PAYMENT_SIMULATION) throw new AppError(403, 'Gunakan halaman pembayaran untuk membayar via QRIS / Virtual Account');
    const o = fnb.fnbFindOrder(code, phone);
    if (o.status === 'cancelled') throw new AppError(409, 'Pesanan sudah dibatalkan');
    if (o.payment_status === 'paid') throw new AppError(409, 'Pesanan sudah dibayar');
    await startPayment(code, { phone }, method);
    await simulatePayment(code, { phone });
    return fnb.fnbFindOrder(code, phone);
  }

  // ----------------------------------------------------------- pembatalan
  function cancelOrderRow(order, reason) {
    transaction(db, () => {
      db.prepare("UPDATE orders SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ? AND status = 'pending'").run(order.id);
      db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = datetime('now') WHERE order_id = ? AND status = 'pending'").run(order.id);
      q.cancelOrphanFnb.run();
    });
    payments.cancelPendingFor('order', order.id);
    notifier.queue('order_cancelled', order.customer_phone,
      `Pesanan *${order.code}* dibatalkan${reason ? ` (${reason})` : ''}. Slot yang dipesan sudah dilepas.`, order.code);
  }

  function cancelOrder(code, auth) {
    const o = findOrderRow(code, auth);
    if (o.status !== 'pending') throw new AppError(409, `Pesanan berstatus "${o.status}", tidak dapat dibatalkan`);
    cancelOrderRow(o);
    return orderView(getOrderRow(o.id));
  }

  function cancelBooking(code, phone, t) {
    const b = findBooking(code, phone, t);
    if (b.status === 'pending') {
      // Belum dibayar: seluruh isi keranjang dibatalkan karena tagihannya satu.
      if (b.order_id) cancelOrderRow(getOrderRow(b.order_id));
      else db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ?").run(b.id);
    } else if (b.status === 'paid') {
      if (hoursUntil(b.date, b.start_hour) < config.CANCEL_MIN_HOURS) {
        throw new AppError(409, `Booking yang sudah dibayar hanya bisa dibatalkan maksimal ${config.CANCEL_MIN_HOURS} jam sebelum jadwal main. Silakan hubungi cabang.`);
      }
      db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ?").run(b.id);
      logEvent(b.id, 'cancelled', 'Dibatalkan pelanggan');
      notifier.queue('booking_cancelled', b.customer_phone,
        `Booking *${b.code}* (${slotLabel(b)}) sudah dibatalkan. Pengembalian dana mengikuti kebijakan cabang; tim kami akan menghubungi Anda.`, b.code);
    } else {
      throw new AppError(409, `Booking berstatus "${b.status}", tidak dapat dibatalkan`);
    }
    q.cancelOrphanFnb.run();
    return getBookingById(b.id);
  }

  // ------------------------------------------------------------ reschedule
  function rescheduleBooking(code, auth, input) {
    const b = findBooking(code, auth.phone, auth.t);
    const elig = rescheduleEligibility(b);
    if (!elig.allowed) throw new AppError(409, 'Booking tidak dapat di-reschedule', [elig.reason]);
    const dur = b.end_hour - b.start_hour;
    const date = String(input.date || '');
    const start = Number(input.start_hour);
    const courtId = b.court_id ? Number(input.court_id || b.court_id) : null;
    if (date === b.date && start === b.start_hour && courtId === b.court_id) {
      throw new AppError(400, 'Jadwal baru sama dengan jadwal sekarang');
    }
    const order = {
      branch: b.branch_id, date, start_hour: start, end_hour: start + dur, court_id: courtId, coach_id: b.coach_id,
      equipment: b.equipment.map((e) => ({ id: e.equipment_id, qty: e.qty })),
    };
    const check = () => {
      const o = buildOrder(order, b.id);
      if (o.total > b.total_amount) {
        throw new AppError(409, 'Harga jadwal baru lebih mahal', [
          `Jadwal baru ${rupiah(o.total)}, booking Anda ${rupiah(b.total_amount)} (selisih ${rupiah(o.total - b.total_amount)}). Pilih jam dengan harga sama atau lebih murah (mis. di luar jam sibuk), atau hubungi cabang.`]);
      }
      return o;
    };
    expireStaleBookings();
    if (input.preview) {
      const o = check();
      return {
        ok: true, date, start_hour: start, end_hour: start + dur, court_name: o.court ? o.court.name : null,
        new_total: o.total, paid_total: b.total_amount,
        note: o.total < b.total_amount ? `Harga jadwal baru ${rupiah(o.total)}; selisih ${rupiah(b.total_amount - o.total)} tidak dikembalikan.` : null,
      };
    }
    const from = slotLabel(b);
    transaction(db, () => {
      const o = check();
      db.prepare(`UPDATE bookings SET date = ?, start_hour = ?, end_hour = ?, court_id = ?,
          reschedule_count = reschedule_count + 1, rescheduled_at = datetime('now'), reminder_sent_at = NULL
        WHERE id = ?`).run(o.date, o.start, o.end, o.court ? o.court.id : null, b.id);
      // Pesanan F&B antar-ke-lapangan yang belum diproses ikut pindah jadwal.
      db.prepare(`UPDATE fnb_orders SET order_date = ?, serve_hour = ?, court_id = ?, updated_at = datetime('now')
        WHERE booking_id = ? AND status = 'received' AND service_type = 'court'`).run(o.date, o.start, o.court ? o.court.id : null, b.id);
      logEvent(b.id, 'rescheduled', `${from} → ${o.court ? o.court.name : 'Tanpa lapangan'} · ${fmtDay(o.date)} · ${pad(o.start)}.00–${pad(o.end)}.00`);
    });
    const nb = getBookingById(b.id);
    notifier.queue('booking_rescheduled', nb.customer_phone,
      `Jadwal booking *${nb.code}* berhasil diubah ✅\n\nSebelumnya: ${from}\nMenjadi: *${slotLabel(nb)}*\n\nE-tiket tetap sama: ${ticketUrl({ code: nb.code, ticket_token: nb.ticket_token })}`, nb.code);
    return nb;
  }

  // --------------------------------------------------------------- e-tiket
  function ticketView(b) {
    const valid = b.status === 'paid' && !b.checked_in_at;
    let state = 'invalid';
    if (b.status === 'paid') state = b.checked_in_at ? 'checked_in' : 'valid';
    else if (b.status === 'completed') state = 'used';
    else if (b.status === 'pending') state = 'unpaid';
    const phone = String(b.customer_phone || '');
    return {
      code: b.code, status: b.status, state, valid,
      branch_name: b.branch_name, branch_slug: b.branch_slug, branch_address: b.branch_address,
      branch_whatsapp: b.branch_whatsapp, branch_maps_url: b.branch_maps_url,
      date: b.date, start_hour: b.start_hour, end_hour: b.end_hour,
      court_id: b.court_id, court_name: b.court_name, court_type: b.court_type, coach_id: b.coach_id, coach_name: b.coach_name,
      court_amount: b.court_amount, coach_amount: b.coach_amount, equipment_amount: b.equipment_amount,
      equipment: b.equipment.map((e) => ({ name: e.name, qty: e.qty, icon: e.icon })),
      players: b.players, customer_name: b.customer_name,
      customer_phone_masked: phone.length > 6 ? `${phone.slice(0, 4)}••••${phone.slice(-3)}` : phone,
      order_code: b.order_code, checked_in_at: b.checked_in_at, reschedule_count: b.reschedule_count,
      reschedule: b.reschedule, total_amount: b.total_amount, payment_method: b.payment_method, paid_at: b.paid_at,
      qr_svg: ['paid', 'completed'].includes(b.status) ? qrSvg(ticketUrl({ code: b.code, ticket_token: b.ticket_token })) : null,
    };
  }

  function getTicket(code, t) {
    expireStaleBookings();
    const row = db.prepare('SELECT id, ticket_token FROM bookings WHERE code = ?').get(String(code || '').trim().toUpperCase());
    if (!row || !t || !safeEq(row.ticket_token, t)) throw new AppError(404, 'E-tiket tidak ditemukan. Buka dari tautan WhatsApp atau halaman Cek Pesanan.');
    const b = getBookingById(row.id);
    if (!['paid', 'completed'].includes(b.status)) b.ticket_token = row.ticket_token;
    return ticketView(b);
  }

  function adminTicket(code) {
    const row = db.prepare('SELECT id FROM bookings WHERE code = ?').get(String(code || '').trim().toUpperCase());
    if (!row) throw new AppError(404, 'Kode booking tidak ditemukan');
    const b = getBookingById(row.id);
    b.ticket_token = b.ticket_token || db.prepare('SELECT ticket_token FROM bookings WHERE id = ?').get(row.id).ticket_token;
    return ticketView(b);
  }

  function adminCheckIn(code) {
    const row = db.prepare('SELECT * FROM bookings WHERE code = ?').get(String(code || '').trim().toUpperCase());
    if (!row) throw new AppError(404, 'Kode booking tidak ditemukan');
    if (row.status !== 'paid') throw new AppError(409, `Tiket tidak berlaku (status "${row.status}")`);
    if (row.checked_in_at) throw new AppError(409, 'Tiket ini sudah check-in sebelumnya');
    const today = nowParts().date;
    if (row.date !== today) throw new AppError(409, `Tiket ini untuk ${fmtDay(row.date)}, bukan hari ini`);
    db.prepare("UPDATE bookings SET checked_in_at = datetime('now') WHERE id = ?").run(row.id);
    logEvent(row.id, 'checked_in', 'Check-in di kasir');
    return adminTicket(row.code);
  }

  // ------------------------------------------------------------ notifikasi
  function notifyOrderCreated(o) {
    const items = db.prepare('SELECT id FROM bookings WHERE order_id = ? ORDER BY date, start_hour').all(o.id).map((r) => getBookingById(r.id));
    notifier.queue('order_created', o.customer_phone, [
      `Halo ${o.customer_name}, pesanan SiPadel *${o.code}* sudah kami terima.`,
      '',
      ...items.map((b) => `• ${slotLabel(b)}`),
      '',
      `Total: *${rupiah(o.total_amount)}*`,
      `Selesaikan pembayaran (QRIS / Virtual Account) sebelum *${fmtClock(holdDeadline(o.created_at))} WIB*:`,
      orderUrl(o),
      '',
      'Bila lewat batas waktu, slot otomatis dilepas.',
    ].join('\n'), o.code);
  }

  function notifyOrderPaid(o) {
    const items = db.prepare('SELECT id FROM bookings WHERE order_id = ? ORDER BY date, start_hour').all(o.id).map((r) => getBookingById(r.id));
    notifier.queue('order_paid', o.customer_phone, [
      `Pembayaran *${o.code}* berhasil ✅ (${METHOD_LABEL[o.payment_method] || o.payment_method}, ${rupiah(o.total_amount)})`,
      '',
      'E-tiket Anda:',
      ...items.filter((b) => b.status === 'paid').flatMap((b) => [`• *${b.code}* — ${slotLabel(b)}`, `  ${ticketUrl({ code: b.code, ticket_token: b.ticket_token })}`]),
      '',
      'Tunjukkan QR e-tiket di kasir saat datang.',
      `Perlu ganti jadwal? Buka e-tiket → Reschedule (paling lambat ${config.RESCHEDULE_MIN_HOURS} jam sebelum main).`,
    ].join('\n'), o.code);
  }

  /** Kirim pengingat WhatsApp N jam sebelum jadwal main (dipanggil berkala). */
  function sendDueReminders() {
    const today = nowParts().date;
    const rows = db.prepare(`SELECT id, date, start_hour FROM bookings WHERE status = 'paid' AND reminder_sent_at IS NULL
      AND date IN (?, ?)`).all(today, addDays(today, 1));
    let n = 0;
    for (const r of rows) {
      const left = hoursUntil(r.date, r.start_hour);
      if (left <= 0 || left > config.WA_REMINDER_HOURS) continue;
      const b = getBookingById(r.id);
      notifier.queue('reminder', b.customer_phone,
        `⏰ Pengingat main padel: *${slotLabel(b)}*.\nDatang 15 menit lebih awal ya. E-tiket: ${ticketUrl({ code: b.code, ticket_token: b.ticket_token })}`, b.code);
      db.prepare("UPDATE bookings SET reminder_sent_at = datetime('now') WHERE id = ?").run(r.id);
      n++;
    }
    return n;
  }

  /** Pekerjaan latar: lepas slot kedaluwarsa, kirim pengingat, kirim ulang WA yang gagal. */
  function startBackground(intervalMs = 60 * 1000) {
    const tick = () => {
      try { expireStaleBookings(); sendDueReminders(); } catch (err) { console.error(err); }
      notifier.flush().catch(() => {});
    };
    const timer = setInterval(tick, intervalMs);
    timer.unref();
    setImmediate(tick);
    return () => clearInterval(timer);
  }

  // -------------------------------------------------------------- admin
  function adminSummary(date) {
    expireStaleBookings();
    const d = isValidDate(date) ? date : nowParts().date;
    const perBranch = db.prepare(`SELECT br.id, br.name, br.slug,
        COUNT(b.id) AS bookings,
        COALESCE(SUM(CASE WHEN b.status IN ('paid','completed') THEN b.total_amount END), 0) AS revenue,
        COALESCE(SUM(CASE WHEN b.status = 'pending' THEN 1 END), 0) AS pending,
        COALESCE(SUM(CASE WHEN b.court_id IS NOT NULL THEN b.end_hour - b.start_hour END), 0) AS court_hours
      FROM branches br
      LEFT JOIN bookings b ON b.branch_id = br.id AND b.date = ? AND b.status IN ('pending','paid','completed')
      GROUP BY br.id ORDER BY br.id`).all(d);
    const capacity = db.prepare(`SELECT br.id, COUNT(c.id) * (br.close_hour - br.open_hour) AS hours
      FROM branches br LEFT JOIN courts c ON c.branch_id = br.id AND c.is_active = 1 GROUP BY br.id`).all();
    for (const row of perBranch) {
      const cap = (capacity.find((c) => c.id === row.id) || {}).hours || 0;
      row.occupancy = cap ? Math.round((row.court_hours / cap) * 100) : 0;
    }
    const month = d.slice(0, 7);
    const monthRevenue = db.prepare(`SELECT COALESCE(SUM(total_amount),0) AS v FROM bookings
      WHERE substr(date,1,7) = ? AND status IN ('paid','completed')`).get(month).v;
    const next7 = db.prepare(`SELECT date, COUNT(*) AS n FROM bookings
      WHERE date >= ? AND date < ? AND status IN ('pending','paid','completed') GROUP BY date ORDER BY date`)
      .all(d, addDays(d, 7));
    const f = fnb.adminFnbSummary(d);
    for (const row of perBranch) {
      const x = f.per_branch.find((r) => r.id === row.id) || {};
      row.fnb_orders = x.orders || 0;
      row.fnb_active = x.active || 0;
      row.fnb_revenue = x.revenue || 0;
      row.fnb_unpaid = x.unpaid || 0;
    }
    return {
      date: d,
      branches: perBranch,
      fnb: {
        orders: perBranch.reduce((s, r) => s + r.fnb_orders, 0),
        active: perBranch.reduce((s, r) => s + r.fnb_active, 0),
        revenue: perBranch.reduce((s, r) => s + r.fnb_revenue, 0),
        unpaid: perBranch.reduce((s, r) => s + r.fnb_unpaid, 0),
        month_revenue: f.month_revenue,
        top_items: f.top_items,
      },
      totals: {
        bookings: perBranch.reduce((s, r) => s + r.bookings, 0),
        revenue: perBranch.reduce((s, r) => s + r.revenue, 0),
        pending: perBranch.reduce((s, r) => s + r.pending, 0),
        month_revenue: monthRevenue,
      },
      next7,
    };
  }

  function adminListBookings({ branch, date, status, q: search, limit } = {}) {
    expireStaleBookings();
    const where = [];
    const params = [];
    if (branch) { where.push('br.slug = ?'); params.push(branch); }
    if (date) { where.push('b.date = ?'); params.push(date); }
    if (status) { where.push('b.status = ?'); params.push(status); }
    if (search) {
      where.push('(b.code LIKE ? OR b.customer_name LIKE ? OR b.customer_phone LIKE ? OR o.code LIKE ?)');
      const s = `%${search}%`;
      params.push(s, s, s, s);
    }
    const lim = Math.min(Math.max(Number(limit) || 200, 1), 500);
    return db.prepare(`SELECT b.id, b.code, b.branch_id, b.court_id, b.coach_id, b.date, b.start_hour, b.end_hour,
        b.customer_name, b.customer_phone, b.customer_email, b.players, b.notes, b.related_code, b.total_amount,
        b.status, b.payment_method, b.created_at, b.paid_at, b.cancelled_at, b.reschedule_count, b.rescheduled_at,
        b.checked_in_at, o.code AS order_code, o.note AS order_note,
        br.name AS branch_name, c.name AS court_name, co.name AS coach_name,
        (SELECT group_concat(e.name || ' ×' || be.qty, ', ') FROM booking_equipment be
          JOIN equipment e ON e.id = be.equipment_id WHERE be.booking_id = b.id) AS equipment_summary
      FROM bookings b JOIN branches br ON br.id = b.branch_id
      LEFT JOIN orders o ON o.id = b.order_id
      LEFT JOIN courts c ON c.id = b.court_id LEFT JOIN coaches co ON co.id = b.coach_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY b.date DESC, b.start_hour DESC, b.id DESC LIMIT ${lim}`).all(...params);
  }

  const ADMIN_TRANSITIONS = {
    pending: ['paid', 'cancelled'],
    paid: ['completed', 'cancelled'],
    completed: [],
    cancelled: [],
    expired: [],
  };

  function adminSetStatus(id, status, paymentMethod) {
    const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(Number(id));
    if (!b) throw new AppError(404, 'Booking tidak ditemukan');
    if (!ADMIN_TRANSITIONS[b.status].includes(status)) {
      throw new AppError(409, `Tidak bisa mengubah status dari "${b.status}" ke "${status}"`);
    }
    const order = b.order_id ? getOrderRow(b.order_id) : null;
    if (status === 'paid') {
      if (order && order.status === 'pending') {
        // Lunas di kasir = seluruh pesanan (satu tagihan) lunas.
        payments.recordManual('order', { id: order.id, code: order.code, amount: order.total_amount }, paymentMethod || 'kasir');
      } else {
        db.prepare("UPDATE bookings SET status='paid', paid_at=datetime('now'), payment_method=? WHERE id=?")
          .run(paymentMethod || 'kasir', b.id);
      }
    } else if (status === 'cancelled') {
      if (b.status === 'pending' && order && order.status === 'pending') cancelOrderRow(order, 'dibatalkan admin');
      else db.prepare("UPDATE bookings SET status='cancelled', cancelled_at=datetime('now') WHERE id=?").run(b.id);
      logEvent(b.id, 'cancelled', 'Dibatalkan admin');
      q.cancelOrphanFnb.run();
    } else {
      db.prepare('UPDATE bookings SET status=? WHERE id=?').run(status, b.id);
    }
    return getBookingById(b.id);
  }

  function adminBookingEvents(id) {
    return db.prepare('SELECT action, detail, created_at FROM booking_events WHERE booking_id = ? ORDER BY id').all(Number(id));
  }

  return {
    ...fnb,
    fnbPayOrder,
    listBranches, branchDetail, schedule, listEquipment, listCoaches,
    quote, createBooking, findBooking, payBooking, cancelBooking,
    quoteCart, createOrder, getOrder, cancelOrder,
    startPayment, paymentStatus, simulatePayment, handleMidtransNotification: (body) => payments.handleMidtransNotification(body),
    rescheduleBooking, getTicket,
    adminSummary, adminListBookings, adminSetStatus, adminTicket, adminCheckIn, adminBookingEvents,
    adminNotifications: (opts) => notifier.list(opts),
    sendDueReminders, startBackground,
    paymentProvider: payments.provider,
    _internal: {
      isPeak, courtPrice, normalizePhone, expireStaleBookings, notifier, payments, dayStatus, getBranch,
      processCart, getOrderRow, orderView, getBookingById, cancelOrderRow, logEvent, validateCustomer, rupiah,
      notifyOrderCreated, adminSummary, fmtDay,
    },
  };
}

function pad(n) { return String(n).padStart(2, '0'); }

module.exports = { createServices, AppError };
