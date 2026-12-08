'use strict';
const crypto = require('node:crypto');
const config = require('./config');
const { transaction } = require('./db');
const { nowParts, isValidDate, dayOfWeek, addDays, diffDays, hoursUntil } = require('./time');
const { AppError } = require('./errors');
const { createFnbServices } = require('./fnb');

/** Status yang "memakan" slot lapangan / pelatih / stok peralatan. */
const BLOCKING_STATUSES = "('pending','paid','completed')";

function createServices(db) {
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
      AND status IN ${BLOCKING_STATUSES} AND start_hour < ? AND end_hour > ? LIMIT 1`),
    coachConflict: db.prepare(`SELECT code FROM bookings WHERE coach_id = ? AND date = ?
      AND status IN ${BLOCKING_STATUSES} AND start_hour < ? AND end_hour > ? LIMIT 1`),
    equipmentUsage: db.prepare(`SELECT be.equipment_id, b.start_hour, b.end_hour, be.qty
      FROM booking_equipment be JOIN bookings b ON b.id = be.booking_id
      WHERE b.branch_id = ? AND b.date = ? AND b.status IN ${BLOCKING_STATUSES}
        AND b.start_hour < ? AND b.end_hour > ?`),
    expire: db.prepare(`UPDATE bookings SET status = 'expired'
      WHERE status = 'pending' AND created_at <= datetime('now', ?)`),
    // Pesanan F&B "antar ke lapangan" yang belum diproses ikut batal bila booking-nya batal/hangus.
    cancelOrphanFnb: db.prepare(`UPDATE fnb_orders SET status = 'cancelled', cancelled_at = datetime('now'),
      updated_at = datetime('now')
      WHERE status = 'received' AND booking_id IN (SELECT id FROM bookings WHERE status IN ('cancelled','expired'))`),
  };

  // Fungsi di bawah dideklarasikan dengan `function`, jadi sudah bisa dipakai di sini (hoisting).
  // eslint-disable-next-line no-use-before-define
  const fnb = createFnbServices(db, { getBranch, normalizePhone, expireStaleBookings });

  function expireStaleBookings() {
    q.expire.run(`-${config.HOLD_MINUTES} minutes`);
    q.cancelOrphanFnb.run();
  }

  function getBranch(slugOrId) {
    const b = /^\d+$/.test(String(slugOrId))
      ? q.branchById.get(Number(slugOrId))
      : q.branchBySlug.get(String(slugOrId));
    if (!b) throw new AppError(404, 'Cabang tidak ditemukan');
    return b;
  }

  function isPeak(date, hour) {
    const dow = dayOfWeek(date);
    return dow === 0 || dow === 6 || hour >= config.PEAK_START_HOUR;
  }

  function courtPrice(court, date, start, end) {
    let total = 0;
    for (let h = start; h < end; h++) total += isPeak(date, h) ? court.peak_price_per_hour : court.price_per_hour;
    return total;
  }

  function coachWorks(coach, date, start, end) {
    const days = coach.work_days.split(',').map(Number);
    return days.includes(dayOfWeek(date)) && start >= coach.work_start && end <= coach.work_end;
  }

  /**
   * Stok peralatan tersedia di rentang [start, end). Karena peminjaman bisa saling
   * tumpang-tindih sebagian, ambil pemakaian tertinggi per jam.
   */
  function equipmentAvailability(branchId, date, start, end) {
    const items = q.equipmentByBranch.all(branchId);
    const usage = q.equipmentUsage.all(branchId, date, end, start);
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
  function validateSlot(branch, date, start, end) {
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
      if (ahead === 0 && hoursUntil(date, start) <= 0) errors.push('Jam mulai sudah lewat');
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

    const courts = q.courtsByBranch.all(b.id).map((c) => ({
      id: c.id, name: c.name, type: c.type,
      price_per_hour: c.price_per_hour, peak_price_per_hour: c.peak_price_per_hour,
      slots: hours.map((h) => {
        const taken = bookings.some((bk) => bk.court_id === c.id && bk.start_hour <= h && bk.end_hour > h);
        return {
          hour: h,
          status: taken ? 'booked' : isPast(h) ? 'past' : 'available',
          peak: isPeak(date, h),
          price: isPeak(date, h) ? c.peak_price_per_hour : c.price_per_hour,
        };
      }),
    }));

    const coaches = q.coachesByBranch.all(b.id).map((c) => ({
      id: c.id, name: c.name, level: c.level, price_per_hour: c.price_per_hour,
      slots: hours.map((h) => {
        let status = 'available';
        if (!coachWorks(c, date, h, h + 1)) status = 'off';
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
      occupancy: totalSlots ? Math.round((booked / totalSlots) * 100) : 0,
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
        out.available = coachWorks(c, date, start, end) && !q.coachConflict.get(c.id, date, end, start);
      }
      return out;
    });
  }

  // ------------------------------------------------------------- quote
  /**
   * Hitung rincian harga & validasi ketersediaan. Dipakai untuk preview (quote)
   * maupun saat membuat booking (di dalam transaksi).
   */
  function buildOrder(input) {
    const branch = getBranch(input.branch);
    const date = String(input.date || '');
    const start = Number(input.start_hour);
    const end = Number(input.end_hour);
    validateSlot(branch, date, start, end);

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
      else if (q.courtConflict.get(court.id, date, end, start)) {
        errors.push(`${court.name} sudah dibooking pada jam tersebut`);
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
      } else if (q.coachConflict.get(coach.id, date, end, start)) {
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
      const avail = equipmentAvailability(branch.id, date, start, end);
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
  function createBooking(input) {
    const name = String(input.customer_name || '').trim();
    const phone = normalizePhone(input.customer_phone);
    const email = String(input.customer_email || '').trim();
    const errors = [];
    if (name.length < 2 || name.length > 80) errors.push('Nama pemesan wajib diisi (2–80 karakter)');
    if (!phone) errors.push('Nomor HP tidak valid (contoh: 081234567890)');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Format email tidak valid');
    const players = input.players ? Number(input.players) : 4;
    if (!Number.isInteger(players) || players < 1 || players > 8) errors.push('Jumlah pemain 1–8 orang');
    if (errors.length) throw new AppError(400, 'Data pemesan tidak valid', errors);

    expireStaleBookings();
    return transaction(db, () => {
      // Cek ulang ketersediaan di dalam transaksi agar tidak terjadi double booking.
      const o = buildOrder(input);
      let code;
      do { code = generateCode(o.date); } while (db.prepare('SELECT 1 FROM bookings WHERE code = ?').get(code));

      const info = db.prepare(`INSERT INTO bookings
        (code, branch_id, court_id, coach_id, date, start_hour, end_hour, customer_name, customer_phone,
         customer_email, players, notes, related_code, court_amount, coach_amount, equipment_amount, total_amount)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        code, o.branch.id, o.court ? o.court.id : null, o.coach ? o.coach.id : null,
        o.date, o.start, o.end, name, phone, email || null, players,
        String(input.notes || '').slice(0, 500) || null,
        String(input.related_code || '').trim().toUpperCase().slice(0, 20) || null,
        o.courtAmount, o.coachAmount, o.equipmentAmount, o.total,
      );
      const bookingId = Number(info.lastInsertRowid);
      const insEq = db.prepare(`INSERT INTO booking_equipment (booking_id, equipment_id, qty, unit_price, subtotal)
        VALUES (?,?,?,?,?)`);
      for (const e of o.equipmentLines) insEq.run(bookingId, e.equipment_id, e.qty, e.unit_price, e.subtotal);
      return getBookingById(bookingId);
    });
  }

  function getBookingById(id) {
    const b = db.prepare(`SELECT b.*, br.name AS branch_name, br.slug AS branch_slug, br.address AS branch_address,
        br.whatsapp AS branch_whatsapp, c.name AS court_name, c.type AS court_type, co.name AS coach_name
      FROM bookings b
      JOIN branches br ON br.id = b.branch_id
      LEFT JOIN courts c ON c.id = b.court_id
      LEFT JOIN coaches co ON co.id = b.coach_id
      WHERE b.id = ?`).get(id);
    if (!b) return null;
    b.equipment = db.prepare(`SELECT be.qty, be.unit_price, be.subtotal, e.name, e.icon
      FROM booking_equipment be JOIN equipment e ON e.id = be.equipment_id WHERE be.booking_id = ?`).all(id);
    if (b.status === 'pending') {
      b.expires_at = db.prepare("SELECT datetime(?, ?) AS t").get(b.created_at, `+${config.HOLD_MINUTES} minutes`).t;
    }
    b.fnb_orders = fnb.fnbOrdersForBooking(id);
    return b;
  }

  function findBooking(code, phone) {
    expireStaleBookings();
    const row = db.prepare('SELECT id, customer_phone FROM bookings WHERE code = ?').get(String(code || '').toUpperCase());
    const p = normalizePhone(phone);
    // Pesan error disamakan supaya kode booking orang lain tidak bisa ditebak.
    if (!row || !p || row.customer_phone !== p) throw new AppError(404, 'Booking tidak ditemukan. Periksa kode booking dan nomor HP.');
    return getBookingById(row.id);
  }

  function payBooking(code, phone, method) {
    if (!config.PAYMENT_SIMULATION) throw new AppError(403, 'Pembayaran online belum diaktifkan');
    if (!config.PAYMENT_METHODS.includes(method)) throw new AppError(400, 'Metode pembayaran tidak valid');
    const b = findBooking(code, phone);
    if (b.status !== 'pending') throw new AppError(409, `Booking berstatus "${b.status}", tidak dapat dibayar`);
    db.prepare("UPDATE bookings SET status = 'paid', payment_method = ?, paid_at = datetime('now') WHERE id = ?")
      .run(method, b.id);
    return getBookingById(b.id);
  }

  function cancelBooking(code, phone) {
    const b = findBooking(code, phone);
    if (b.status === 'pending') {
      // boleh batal kapan saja sebelum dibayar
    } else if (b.status === 'paid') {
      if (hoursUntil(b.date, b.start_hour) < config.CANCEL_MIN_HOURS) {
        throw new AppError(409, `Booking yang sudah dibayar hanya bisa dibatalkan maksimal ${config.CANCEL_MIN_HOURS} jam sebelum jadwal main. Silakan hubungi cabang.`);
      }
    } else {
      throw new AppError(409, `Booking berstatus "${b.status}", tidak dapat dibatalkan`);
    }
    db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ?").run(b.id);
    q.cancelOrphanFnb.run();
    return getBookingById(b.id);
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
      where.push('(b.code LIKE ? OR b.customer_name LIKE ? OR b.customer_phone LIKE ?)');
      const s = `%${search}%`;
      params.push(s, s, s);
    }
    const lim = Math.min(Math.max(Number(limit) || 200, 1), 500);
    return db.prepare(`SELECT b.*, br.name AS branch_name, c.name AS court_name, co.name AS coach_name,
        (SELECT group_concat(e.name || ' ×' || be.qty, ', ') FROM booking_equipment be
          JOIN equipment e ON e.id = be.equipment_id WHERE be.booking_id = b.id) AS equipment_summary
      FROM bookings b JOIN branches br ON br.id = b.branch_id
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
    if (status === 'paid') {
      db.prepare("UPDATE bookings SET status='paid', paid_at=datetime('now'), payment_method=? WHERE id=?")
        .run(paymentMethod || 'kasir', b.id);
    } else if (status === 'cancelled') {
      db.prepare("UPDATE bookings SET status='cancelled', cancelled_at=datetime('now') WHERE id=?").run(b.id);
      q.cancelOrphanFnb.run();
    } else {
      db.prepare('UPDATE bookings SET status=? WHERE id=?').run(status, b.id);
    }
    return getBookingById(b.id);
  }

  return {
    ...fnb,
    listBranches, branchDetail, schedule, listEquipment, listCoaches,
    quote, createBooking, findBooking, payBooking, cancelBooking,
    adminSummary, adminListBookings, adminSetStatus,
    _internal: { isPeak, courtPrice, normalizePhone, expireStaleBookings },
  };
}

function pad(n) { return String(n).padStart(2, '0'); }

module.exports = { createServices, AppError };
