'use strict';
/**
 * Pembayaran otomatis lewat payment gateway (QRIS & Virtual Account).
 *
 * Provider:
 *  - simulation : untuk demo. QR/VA dibuat lokal, pembayaran dikonfirmasi lewat tombol simulasi.
 *  - midtrans   : Midtrans Core API. Status lunas masuk otomatis lewat notifikasi (webhook)
 *                 ke /api/payments/midtrans/notify, dan dicek ulang ke API Midtrans saat
 *                 halaman pembayaran memantau status (bila webhook belum diatur).
 *
 * Semua provider mengembalikan bentuk yang sama sehingga alur pesanan tidak peduli provider mana yang aktif.
 */
const crypto = require('node:crypto');
const { AppError } = require('./errors');
const { transaction } = require('./db');
const { qrSvg } = require('./qr');

const VA_BANK = { va_bca: 'bca', va_bni: 'bni', va_bri: 'bri', va_mandiri: 'mandiri', va_permata: 'permata' };

function randomDigits(n) {
  let s = '';
  for (const b of crypto.randomBytes(n)) s += String(b % 10);
  return s;
}

// ------------------------------------------------------------------ providers
function simulationProvider() {
  const prefix = { bca: '70012', bni: '988', bri: '26215', permata: '8558', mandiri: '' };
  return {
    name: 'simulation',
    remoteStatus: false,
    async charge({ externalId, amount, method, customer }) {
      const ref = `SIM-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      if (method === 'qris') {
        return { provider_ref: ref, qr_string: `SIPADEL-SIMULASI-QRIS|${externalId}|${amount}` };
      }
      const bank = VA_BANK[method];
      const tail = String(customer.phone || '').replace(/\D/g, '').slice(-8).padStart(8, '0');
      if (bank === 'mandiri') return { provider_ref: ref, bank, biller_code: '70012', va_number: `${randomDigits(4)}${tail}` };
      return { provider_ref: ref, bank, va_number: `${prefix[bank]}${tail}${randomDigits(2)}` };
    },
    async status() { return null; },
    async cancel() {},
  };
}

function midtransProvider({ serverKey, isProduction, fetchImpl = fetch }) {
  const base = isProduction ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com';
  const auth = `Basic ${Buffer.from(`${serverKey}:`).toString('base64')}`;

  async function call(method, path, body) {
    if (!serverKey) throw new AppError(503, 'Payment gateway belum dikonfigurasi', ['MIDTRANS_SERVER_KEY belum diisi']);
    let res;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: auth },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new AppError(502, 'Payment gateway tidak dapat dihubungi, coba lagi sebentar');
    }
    return res.json().catch(() => ({}));
  }

  return {
    name: 'midtrans',
    remoteStatus: true,
    async charge({ externalId, amount, method, customer, expiryMinutes }) {
      const body = {
        transaction_details: { order_id: externalId, gross_amount: amount },
        customer_details: {
          first_name: String(customer.name || '').slice(0, 50),
          phone: customer.phone,
          ...(customer.email ? { email: customer.email } : {}),
        },
        custom_expiry: { expiry_duration: Math.max(1, expiryMinutes), unit: 'minute' },
      };
      const bank = VA_BANK[method];
      if (method === 'qris') Object.assign(body, { payment_type: 'qris', qris: { acquirer: 'gopay' } });
      else if (bank === 'mandiri') Object.assign(body, { payment_type: 'echannel', echannel: { bill_info1: 'Pembayaran', bill_info2: 'SiPadel' } });
      else Object.assign(body, { payment_type: 'bank_transfer', bank_transfer: { bank } });

      const r = await call('POST', '/v2/charge', body);
      if (String(r.status_code) !== '201') {
        throw new AppError(502, 'Gagal membuat tagihan pembayaran', [r.status_message || 'Respons payment gateway tidak dikenali']);
      }
      const out = { provider_ref: r.transaction_id || null, raw: r };
      if (method === 'qris') {
        out.qr_string = r.qr_string || null;
        if (!out.qr_string) throw new AppError(502, 'Payment gateway tidak mengirim kode QRIS');
      } else if (bank === 'mandiri') {
        Object.assign(out, { bank, va_number: r.bill_key, biller_code: r.biller_code });
      } else if (bank === 'permata') {
        Object.assign(out, { bank, va_number: r.permata_va_number });
      } else {
        Object.assign(out, { bank, va_number: (r.va_numbers && r.va_numbers[0] && r.va_numbers[0].va_number) || null });
      }
      return out;
    },
    async status(externalId) {
      const r = await call('GET', `/v2/${encodeURIComponent(externalId)}/status`);
      if (!r.transaction_status) return null;
      return { status: mapMidtransStatus(r.transaction_status, r.fraud_status), gross_amount: r.gross_amount, provider_ref: r.transaction_id };
    },
    async cancel(externalId) {
      await call('POST', `/v2/${encodeURIComponent(externalId)}/cancel`).catch(() => {});
    },
    verifySignature(n) {
      const expected = crypto.createHash('sha512')
        .update(`${n.order_id}${n.status_code}${n.gross_amount}${serverKey}`).digest('hex');
      const given = String(n.signature_key || '');
      return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    },
  };
}

function mapMidtransStatus(ts, fraud) {
  switch (ts) {
    case 'settlement': return 'paid';
    case 'capture': return !fraud || fraud === 'accept' ? 'paid' : 'pending';
    case 'pending': return 'pending';
    case 'expire': return 'expired';
    case 'cancel': return 'cancelled';
    case 'deny': case 'failure': return 'failed';
    default: return 'pending';
  }
}

function createProvider(cfg, fetchImpl) {
  if (cfg.PAYMENT_PROVIDER === 'midtrans') {
    return midtransProvider({ serverKey: cfg.MIDTRANS_SERVER_KEY, isProduction: cfg.MIDTRANS_IS_PRODUCTION, fetchImpl });
  }
  return simulationProvider();
}

// -------------------------------------------------------------------- service
/**
 * @param onPaid  dipanggil di dalam transaksi saat sebuah tagihan lunas: (payment) => void
 */
function createPayments(db, { cfg, onPaid, fetchImpl }) {
  const provider = createProvider(cfg, fetchImpl);
  const q = {
    byId: db.prepare('SELECT * FROM payments WHERE id = ?'),
    byExternal: db.prepare('SELECT * FROM payments WHERE external_id = ?'),
    pendingFor: db.prepare(`SELECT * FROM payments WHERE ref_type = ? AND ref_id = ? AND status = 'pending'
      ORDER BY id DESC LIMIT 1`),
    latestFor: db.prepare(`SELECT * FROM payments WHERE ref_type = ? AND ref_id = ?
      ORDER BY (status = 'paid') DESC, id DESC LIMIT 1`),
    countFor: db.prepare('SELECT COUNT(*) AS n FROM payments WHERE ref_type = ? AND ref_id = ?'),
    expire: db.prepare("UPDATE payments SET status = 'expired' WHERE status = 'pending' AND expires_at <= datetime('now')"),
    setStatus: db.prepare('UPDATE payments SET status = ? WHERE id = ? AND status = ?'),
    checked: db.prepare("UPDATE payments SET checked_at = datetime('now') WHERE id = ?"),
  };
  const busy = new Set();

  function expireStale() { q.expire.run(); }

  function cancelPendingFor(refType, refId) {
    const rows = db.prepare(`SELECT * FROM payments WHERE ref_type = ? AND ref_id = ? AND status = 'pending'`).all(refType, refId);
    for (const p of rows) {
      q.setStatus.run('cancelled', p.id, 'pending');
      provider.cancel(p.external_id).catch(() => {});
    }
  }

  /**
   * Buat (atau pakai ulang) tagihan untuk sebuah pesanan.
   * ref: { id, code, amount, expiresAt ('YYYY-MM-DD HH:MM:SS' UTC), customer: { name, phone, email } }
   */
  async function start(refType, ref, method) {
    if (!cfg.PAYMENT_METHODS.includes(method)) throw new AppError(400, 'Metode pembayaran tidak valid');
    const key = `${refType}:${ref.id}`;
    if (busy.has(key)) throw new AppError(409, 'Tagihan sedang dibuat, tunggu sebentar');
    busy.add(key);
    try {
      expireStale();
      const existing = q.pendingFor.get(refType, ref.id);
      if (existing && existing.method === method && existing.amount === ref.amount && existing.provider === provider.name) return existing;
      if (existing) cancelPendingFor(refType, ref.id);

      const msLeft = new Date(`${ref.expiresAt.replace(' ', 'T')}Z`).getTime() - Date.now();
      if (msLeft <= 30 * 1000) throw new AppError(409, 'Batas waktu pembayaran sudah habis');
      const externalId = `${ref.code}-${q.countFor.get(refType, ref.id).n + 1}`;
      const r = await provider.charge({
        externalId, amount: ref.amount, method, customer: ref.customer, expiryMinutes: Math.floor(msLeft / 60000),
      });
      const info = db.prepare(`INSERT INTO payments
        (ref_type, ref_id, provider, method, external_id, amount, qr_string, va_number, bank, biller_code, provider_ref, expires_at, raw)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        refType, ref.id, provider.name, method, externalId, ref.amount,
        r.qr_string || null, r.va_number || null, r.bank || null, r.biller_code || null, r.provider_ref || null,
        ref.expiresAt, r.raw ? JSON.stringify(r.raw).slice(0, 4000) : null,
      );
      return q.byId.get(Number(info.lastInsertRowid));
    } finally {
      busy.delete(key);
    }
  }

  /** Terapkan status dari gateway. Mengembalikan baris payment terbaru. */
  function apply(payment, status, { grossAmount, providerRef } = {}) {
    if (status === 'paid') {
      if (payment.status === 'paid') return payment;
      if (grossAmount !== undefined && Math.round(Number(grossAmount)) !== payment.amount) {
        throw new AppError(400, 'Nominal pembayaran tidak cocok dengan tagihan');
      }
      transaction(db, () => {
        const fresh = q.byId.get(payment.id);
        if (fresh.status === 'paid') return;
        db.prepare(`UPDATE payments SET status = 'paid', paid_at = datetime('now'),
          provider_ref = COALESCE(?, provider_ref) WHERE id = ?`).run(providerRef || null, payment.id);
        // Tagihan lain (metode berbeda) untuk pesanan yang sama tidak berlaku lagi.
        db.prepare(`UPDATE payments SET status = 'cancelled' WHERE ref_type = ? AND ref_id = ? AND id <> ? AND status = 'pending'`)
          .run(payment.ref_type, payment.ref_id, payment.id);
        onPaid(q.byId.get(payment.id));
      });
    } else if (['expired', 'cancelled', 'failed'].includes(status) && payment.status === 'pending') {
      q.setStatus.run(status, payment.id, 'pending');
    }
    return q.byId.get(payment.id);
  }

  /** Cek ulang ke gateway (dibatasi tiap 5 detik per tagihan). */
  async function refresh(payment) {
    if (!payment || payment.status === 'paid' || !provider.remoteStatus || payment.provider !== provider.name) return payment;
    const last = payment.checked_at ? new Date(`${payment.checked_at.replace(' ', 'T')}Z`).getTime() : 0;
    if (Date.now() - last < 5000) return payment;
    q.checked.run(payment.id);
    try {
      const r = await provider.status(payment.external_id);
      if (r) return apply(q.byId.get(payment.id), r.status, { grossAmount: r.gross_amount, providerRef: r.provider_ref });
    } catch { /* gateway sedang bermasalah: pakai status lokal */ }
    return q.byId.get(payment.id);
  }

  /** Notifikasi HTTP dari Midtrans. */
  function handleMidtransNotification(body) {
    if (provider.name !== 'midtrans') throw new AppError(404, 'Payment gateway Midtrans tidak aktif');
    if (!body || !body.order_id || !provider.verifySignature(body)) throw new AppError(403, 'Signature notifikasi tidak valid');
    const payment = q.byExternal.get(String(body.order_id));
    if (!payment) return { ok: true, ignored: true };
    const status = mapMidtransStatus(body.transaction_status, body.fraud_status);
    const updated = apply(payment, status, { grossAmount: body.gross_amount, providerRef: body.transaction_id });
    return { ok: true, status: updated.status };
  }

  /** Mode demo: anggap tagihan dibayar. */
  function simulate(payment) {
    if (provider.name !== 'simulation') throw new AppError(403, 'Simulasi pembayaran tidak tersedia');
    if (!payment || payment.status !== 'pending') throw new AppError(409, 'Tidak ada tagihan yang menunggu pembayaran');
    return apply(payment, 'paid');
  }

  /** Catat pembayaran di kasir (admin). */
  function recordManual(refType, ref, method = 'kasir') {
    const externalId = `${ref.code}-K${q.countFor.get(refType, ref.id).n + 1}`;
    const info = db.prepare(`INSERT INTO payments (ref_type, ref_id, provider, method, external_id, amount, expires_at)
      VALUES (?,?,?,?,?,?, datetime('now'))`).run(refType, ref.id, 'manual', method, externalId, ref.amount);
    return apply(q.byId.get(Number(info.lastInsertRowid)), 'paid');
  }

  function view(p) {
    if (!p) return null;
    return {
      id: p.id,
      method: p.method,
      provider: p.provider,
      status: p.status,
      amount: p.amount,
      bank: p.bank,
      va_number: p.va_number,
      biller_code: p.biller_code,
      qr_svg: p.qr_string ? qrSvg(p.qr_string) : null,
      expires_at: p.expires_at,
      paid_at: p.paid_at,
      simulation: p.provider === 'simulation',
    };
  }

  return {
    provider: provider.name,
    start, apply, refresh, simulate, recordManual, handleMidtransNotification, view, expireStale, cancelPendingFor,
    pendingFor: (t, id) => q.pendingFor.get(t, id),
    latestFor: (t, id) => q.latestFor.get(t, id),
  };
}

module.exports = { createPayments, mapMidtransStatus, midtransProvider, VA_BANK };
