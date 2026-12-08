'use strict';
/**
 * Restoran (F&B): menu, pesanan makan di tempat / antar ke lapangan / bawa pulang,
 * status dapur, dan pembayaran.
 *
 * Alur status dapur:  received → preparing → ready → served   (atau cancelled)
 * Status pembayaran terpisah: unpaid → paid (online/simulasi atau di kasir).
 */
const crypto = require('node:crypto');
const config = require('./config');
const { transaction } = require('./db');
const { AppError } = require('./errors');
const { nowParts, isValidDate, hoursUntil } = require('./time');

const SERVICE_TYPES = ['dine_in', 'court', 'takeaway'];
const KITCHEN_TRANSITIONS = {
  received: ['preparing', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['served'],
  served: [],
  cancelled: [],
};

function pad(n) { return String(n).padStart(2, '0'); }

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ getBranch: Function, normalizePhone: Function, expireStaleBookings: Function }} core
 */
function createFnbServices(db, core) {
  const { getBranch, normalizePhone, expireStaleBookings } = core;

  const q = {
    restoByBranch: db.prepare('SELECT * FROM restaurants WHERE branch_id = ?'),
    menuByResto: db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? ORDER BY id'),
    orderByCode: db.prepare('SELECT id, customer_phone FROM fnb_orders WHERE code = ?'),
    orderItems: db.prepare('SELECT menu_item_id, name, qty, unit_price, subtotal FROM fnb_order_items WHERE order_id = ? ORDER BY id'),
  };

  function restaurantOf(branch) {
    const r = q.restoByBranch.get(branch.id);
    if (!r) throw new AppError(404, `${branch.name} belum memiliki restoran`);
    return r;
  }

  const isOpenAt = (r, hour) => hour >= r.open_hour && hour < r.close_hour;

  // ------------------------------------------------------------------ menu
  function getMenu(slug) {
    const branch = getBranch(slug);
    const r = restaurantOf(branch);
    const now = nowParts();
    const items = q.menuByResto.all(r.id);
    return {
      branch: { id: branch.id, slug: branch.slug, name: branch.name, color: branch.color, whatsapp: branch.whatsapp },
      restaurant: { ...r, is_open_now: isOpenAt(r, now.hour) },
      categories: [...new Set(items.map((m) => m.category))],
      items,
      service_pct: config.FNB_SERVICE_PCT,
      tax_pct: config.FNB_TAX_PCT,
    };
  }

  // ----------------------------------------------------------------- harga
  function priceItems(r, rawItems) {
    const errors = [];
    const wanted = (Array.isArray(rawItems) ? rawItems : [])
      .map((i) => ({ id: Number(i.id ?? i.menu_item_id), qty: Number(i.qty) }))
      .filter((i) => i.id && i.qty !== 0);
    if (!wanted.length) throw new AppError(400, 'Keranjang masih kosong', ['Pilih minimal satu menu']);
    if (wanted.length > config.FNB_MAX_LINES) {
      throw new AppError(400, 'Pesanan terlalu banyak', [`Maksimal ${config.FNB_MAX_LINES} jenis menu per pesanan`]);
    }
    const menu = new Map(q.menuByResto.all(r.id).map((m) => [m.id, m]));
    const lines = [];
    const seen = new Set();
    for (const w of wanted) {
      const m = menu.get(w.id);
      if (!m) { errors.push('Menu tidak ditemukan di restoran ini'); continue; }
      if (seen.has(w.id)) { errors.push(`${m.name} tercantum dua kali`); continue; }
      seen.add(w.id);
      if (!Number.isInteger(w.qty) || w.qty < 1 || w.qty > config.FNB_MAX_QTY) {
        errors.push(`Jumlah ${m.name} harus 1–${config.FNB_MAX_QTY}`);
        continue;
      }
      if (!m.is_available) { errors.push(`${m.name} sedang habis`); continue; }
      lines.push({ menu_item_id: m.id, name: m.name, qty: w.qty, unit_price: m.price, subtotal: m.price * w.qty });
    }
    if (errors.length) throw new AppError(409, 'Pesanan tidak dapat diproses', errors);
    const subtotal = lines.reduce((s, l) => s + l.subtotal, 0);
    const service = Math.round((subtotal * config.FNB_SERVICE_PCT) / 100);
    const tax = Math.round(((subtotal + service) * config.FNB_TAX_PCT) / 100);
    return { lines, subtotal, service_charge: service, tax, total: subtotal + service + tax };
  }

  function quote(input) {
    const branch = getBranch(input.branch);
    const r = restaurantOf(branch);
    return { restaurant: r.name, ...priceItems(r, input.items), service_pct: config.FNB_SERVICE_PCT, tax_pct: config.FNB_TAX_PCT };
  }

  // ---------------------------------------------------------------- pesan
  function validateCustomer(input) {
    const name = String(input.customer_name || '').trim();
    const phone = normalizePhone(input.customer_phone);
    const errors = [];
    if (name.length < 2 || name.length > 80) errors.push('Nama pemesan wajib diisi (2–80 karakter)');
    if (!phone) errors.push('Nomor HP tidak valid (contoh: 081234567890)');
    if (!SERVICE_TYPES.includes(input.service_type)) errors.push('Pilih cara penyajian: makan di restoran, antar ke lapangan, atau bawa pulang');
    const tableNo = String(input.table_no || '').trim();
    if (input.service_type === 'dine_in' && tableNo && !/^[A-Za-z0-9 \-]{1,10}$/.test(tableNo)) {
      errors.push('Nomor meja maksimal 10 karakter (huruf/angka)');
    }
    if (input.service_type === 'court' && !String(input.booking_code || '').trim()) {
      errors.push('Masukkan kode booking lapangan untuk pesanan antar ke lapangan');
    }
    if (errors.length) throw new AppError(400, 'Data pesanan tidak valid', errors);
    return { name, phone, tableNo: tableNo || null };
  }

  /** Tentukan kapan pesanan disajikan & pastikan restoran buka pada saat itu. */
  function resolveServing(branch, r, input, phone) {
    const now = nowParts();
    const closed = () => new AppError(409, `${r.name} sedang tutup`,
      [`Jam buka restoran ${pad(r.open_hour)}.00–${pad(r.close_hour)}.00 WIB`]);

    if (input.service_type !== 'court') {
      if (!isOpenAt(r, now.hour)) throw closed();
      return { orderDate: now.date, serveHour: null, booking: null };
    }

    expireStaleBookings();
    const code = String(input.booking_code || '').trim().toUpperCase();
    const bk = db.prepare(`SELECT b.*, c.name AS court_name FROM bookings b
      LEFT JOIN courts c ON c.id = b.court_id WHERE b.code = ?`).get(code);
    // Pesan disamakan agar kode booking milik orang lain tidak bisa ditebak.
    if (!bk || bk.customer_phone !== phone) {
      throw new AppError(404, 'Booking tidak ditemukan', ['Pastikan kode booking benar dan nomor HP sama dengan saat booking lapangan']);
    }
    if (bk.branch_id !== branch.id) throw new AppError(409, 'Booking tersebut untuk cabang lain', [`Booking ${bk.code} bukan di ${branch.name}`]);
    if (!bk.court_id) throw new AppError(409, 'Booking tersebut tidak menyewa lapangan', ['Pilih "Makan di restoran" atau "Bawa pulang"']);
    if (!['pending', 'paid'].includes(bk.status)) {
      throw new AppError(409, `Booking berstatus "${bk.status}"`, ['Pesanan antar ke lapangan hanya untuk booking yang aktif']);
    }
    if (hoursUntil(bk.date, bk.end_hour) <= 0) throw new AppError(409, 'Jadwal main booking tersebut sudah selesai');

    if (hoursUntil(bk.date, bk.start_hour) <= 0) {
      // Sedang bermain: siapkan sekarang juga.
      if (!isOpenAt(r, now.hour)) throw closed();
      return { orderDate: now.date, serveHour: null, booking: bk };
    }
    if (!isOpenAt(r, bk.start_hour)) {
      throw new AppError(409, `${r.name} belum/tidak buka pada jam main`,
        [`Jam main ${pad(bk.start_hour)}.00, restoran buka ${pad(r.open_hour)}.00–${pad(r.close_hour)}.00`]);
    }
    return { orderDate: bk.date, serveHour: bk.start_hour, booking: bk };
  }

  function generateCode(date) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let rnd = '';
    for (const b of crypto.randomBytes(5)) rnd += alphabet[b % alphabet.length];
    return `FB${date.slice(2).replace(/-/g, '')}${rnd}`;
  }

  function createOrder(input) {
    const { name, phone, tableNo } = validateCustomer(input);
    const branch = getBranch(input.branch);
    const r = restaurantOf(branch);
    const priced = priceItems(r, input.items);
    const serving = resolveServing(branch, r, input, phone);

    return transaction(db, () => {
      let code;
      do { code = generateCode(serving.orderDate); } while (q.orderByCode.get(code));
      const info = db.prepare(`INSERT INTO fnb_orders
        (code, branch_id, restaurant_id, booking_id, court_id, service_type, table_no, order_date, serve_hour,
         customer_name, customer_phone, notes, subtotal, service_charge, tax, total)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        code, branch.id, r.id,
        serving.booking ? serving.booking.id : null,
        serving.booking ? serving.booking.court_id : null,
        input.service_type, input.service_type === 'dine_in' ? tableNo : null,
        serving.orderDate, serving.serveHour, name, phone,
        String(input.notes || '').trim().slice(0, 300) || null,
        priced.subtotal, priced.service_charge, priced.tax, priced.total,
      );
      const id = Number(info.lastInsertRowid);
      const ins = db.prepare(`INSERT INTO fnb_order_items (order_id, menu_item_id, name, qty, unit_price, subtotal)
        VALUES (?,?,?,?,?,?)`);
      for (const l of priced.lines) ins.run(id, l.menu_item_id, l.name, l.qty, l.unit_price, l.subtotal);
      return getOrderById(id);
    });
  }

  function getOrderById(id) {
    const o = db.prepare(`SELECT o.*, br.name AS branch_name, br.slug AS branch_slug, br.whatsapp AS branch_whatsapp,
        r.name AS restaurant_name, c.name AS court_name, b.code AS booking_code, b.start_hour AS booking_start,
        b.end_hour AS booking_end
      FROM fnb_orders o
      JOIN branches br ON br.id = o.branch_id
      JOIN restaurants r ON r.id = o.restaurant_id
      LEFT JOIN courts c ON c.id = o.court_id
      LEFT JOIN bookings b ON b.id = o.booking_id
      WHERE o.id = ?`).get(id);
    if (!o) return null;
    o.items = q.orderItems.all(id);
    return o;
  }

  function findOrder(code, phone) {
    expireStaleBookings();
    const row = q.orderByCode.get(String(code || '').trim().toUpperCase());
    const p = normalizePhone(phone);
    if (!row || !p || row.customer_phone !== p) {
      throw new AppError(404, 'Pesanan tidak ditemukan. Periksa kode pesanan dan nomor HP.');
    }
    return getOrderById(row.id);
  }

  function payOrder(code, phone, method) {
    if (!config.PAYMENT_SIMULATION) throw new AppError(403, 'Pembayaran online belum diaktifkan');
    if (!config.PAYMENT_METHODS.includes(method)) throw new AppError(400, 'Metode pembayaran tidak valid');
    const o = findOrder(code, phone);
    if (o.status === 'cancelled') throw new AppError(409, 'Pesanan sudah dibatalkan');
    if (o.payment_status === 'paid') throw new AppError(409, 'Pesanan sudah dibayar');
    db.prepare(`UPDATE fnb_orders SET payment_status = 'paid', payment_method = ?, paid_at = datetime('now'),
      updated_at = datetime('now') WHERE id = ?`).run(method, o.id);
    return getOrderById(o.id);
  }

  function cancelOrder(code, phone) {
    const o = findOrder(code, phone);
    if (o.status !== 'received') {
      const why = o.status === 'cancelled' ? 'Pesanan sudah dibatalkan' : 'Pesanan sudah diproses dapur dan tidak bisa dibatalkan. Silakan hubungi restoran.';
      throw new AppError(409, why);
    }
    db.prepare(`UPDATE fnb_orders SET status = 'cancelled', cancelled_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ?`).run(o.id);
    return getOrderById(o.id);
  }

  /** Ringkasan pesanan F&B yang terkait satu booking lapangan (untuk bukti booking). */
  function ordersForBooking(bookingId) {
    return db.prepare(`SELECT code, total, status, payment_status, serve_hour FROM fnb_orders
      WHERE booking_id = ? ORDER BY id`).all(bookingId);
  }

  // ------------------------------------------------------------------ admin
  function adminListOrders({ branch, date, status, q: search } = {}) {
    expireStaleBookings();
    const where = [];
    const params = [];
    if (branch) { where.push('br.slug = ?'); params.push(branch); }
    if (date) {
      if (!isValidDate(date)) throw new AppError(400, 'Tanggal tidak valid');
      where.push('o.order_date = ?'); params.push(date);
    }
    if (status === 'active') where.push("o.status IN ('received','preparing','ready')");
    else if (status === 'unpaid') where.push("o.payment_status = 'unpaid' AND o.status <> 'cancelled'");
    else if (status) { where.push('o.status = ?'); params.push(status); }
    if (search) {
      where.push('(o.code LIKE ? OR o.customer_name LIKE ? OR o.customer_phone LIKE ? OR b.code LIKE ?)');
      const s = `%${search}%`;
      params.push(s, s, s, s);
    }
    return db.prepare(`SELECT o.*, br.name AS branch_name, c.name AS court_name, b.code AS booking_code,
        (SELECT group_concat(i.name || ' ×' || i.qty, ', ') FROM fnb_order_items i WHERE i.order_id = o.id) AS items_summary
      FROM fnb_orders o JOIN branches br ON br.id = o.branch_id
      LEFT JOIN courts c ON c.id = o.court_id LEFT JOIN bookings b ON b.id = o.booking_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY o.order_date DESC,
        CASE o.status WHEN 'received' THEN 0 WHEN 'preparing' THEN 1 WHEN 'ready' THEN 2 ELSE 3 END,
        COALESCE(o.serve_hour, 0), o.id DESC
      LIMIT 300`).all(...params);
  }

  function adminSetStatus(id, status, paymentMethod) {
    const o = db.prepare('SELECT * FROM fnb_orders WHERE id = ?').get(Number(id));
    if (!o) throw new AppError(404, 'Pesanan tidak ditemukan');
    if (status === 'paid') {
      if (o.status === 'cancelled') throw new AppError(409, 'Pesanan sudah dibatalkan');
      if (o.payment_status === 'paid') throw new AppError(409, 'Pesanan sudah dibayar');
      db.prepare(`UPDATE fnb_orders SET payment_status = 'paid', payment_method = ?, paid_at = datetime('now'),
        updated_at = datetime('now') WHERE id = ?`).run(paymentMethod || 'kasir', o.id);
      return getOrderById(o.id);
    }
    if (!(KITCHEN_TRANSITIONS[o.status] || []).includes(status)) {
      throw new AppError(409, `Tidak bisa mengubah status dari "${o.status}" ke "${status}"`);
    }
    db.prepare(`UPDATE fnb_orders SET status = ?, updated_at = datetime('now')
      ${status === 'cancelled' ? ", cancelled_at = datetime('now')" : ''} WHERE id = ?`).run(status, o.id);
    return getOrderById(o.id);
  }

  function adminMenu(slug) {
    return getMenu(slug);
  }

  function adminSetAvailability(id, available) {
    const m = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(Number(id));
    if (!m) throw new AppError(404, 'Menu tidak ditemukan');
    const on = available === true || available === 1 || available === '1' || available === 'true';
    db.prepare('UPDATE menu_items SET is_available = ? WHERE id = ?').run(on ? 1 : 0, m.id);
    return db.prepare('SELECT * FROM menu_items WHERE id = ?').get(m.id);
  }

  /** Angka F&B untuk dashboard admin (per cabang, berdasarkan tanggal pesanan). */
  function adminSummary(date) {
    const rows = db.prepare(`SELECT br.id,
        COUNT(o.id) AS orders,
        COALESCE(SUM(CASE WHEN o.status IN ('received','preparing','ready') THEN 1 END), 0) AS active,
        COALESCE(SUM(CASE WHEN o.payment_status = 'paid' THEN o.total END), 0) AS revenue,
        COALESCE(SUM(CASE WHEN o.payment_status = 'unpaid' THEN o.total END), 0) AS unpaid
      FROM branches br
      LEFT JOIN fnb_orders o ON o.branch_id = br.id AND o.order_date = ? AND o.status <> 'cancelled'
      GROUP BY br.id ORDER BY br.id`).all(date);
    const top = db.prepare(`SELECT i.name, SUM(i.qty) AS qty FROM fnb_order_items i
      JOIN fnb_orders o ON o.id = i.order_id
      WHERE o.order_date = ? AND o.status <> 'cancelled' GROUP BY i.name ORDER BY qty DESC, i.name LIMIT 5`).all(date);
    const month = db.prepare(`SELECT COALESCE(SUM(total),0) AS v FROM fnb_orders
      WHERE substr(order_date,1,7) = ? AND payment_status = 'paid' AND status <> 'cancelled'`).get(date.slice(0, 7)).v;
    return { per_branch: rows, top_items: top, month_revenue: month };
  }

  return {
    fnbMenu: getMenu,
    fnbQuote: quote,
    fnbCreateOrder: createOrder,
    fnbFindOrder: findOrder,
    fnbPayOrder: payOrder,
    fnbCancelOrder: cancelOrder,
    fnbOrdersForBooking: ordersForBooking,
    adminFnbOrders: adminListOrders,
    adminFnbSetStatus: adminSetStatus,
    adminFnbMenu: adminMenu,
    adminFnbSetAvailability: adminSetAvailability,
    adminFnbSummary: adminSummary,
  };
}

module.exports = { createFnbServices, SERVICE_TYPES, KITCHEN_TRANSITIONS };
