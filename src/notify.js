'use strict';
/**
 * Notifikasi WhatsApp lewat kotak keluar (tabel notifications).
 *
 * Provider:
 *  - log    : pesan hanya dicatat dan bisa dilihat/dikirim manual dari dashboard admin.
 *  - fonnte : dikirim otomatis lewat API Fonnte (https://fonnte.com), butuh FONNTE_TOKEN.
 *
 * Pengiriman berjalan di latar belakang sehingga tidak memperlambat booking/pembayaran;
 * gagal kirim dicoba ulang hingga 3 kali.
 */
const MAX_ATTEMPTS = 3;

function createNotifier(db, cfg, { fetchImpl = fetch } = {}) {
  const ins = db.prepare('INSERT INTO notifications (event, ref_code, to_phone, body, provider) VALUES (?,?,?,?,?)');
  let scheduled = false;
  let running = false;

  function queue(event, phone, body, refCode) {
    // Walk-in tanpa nomor HP disimpan sebagai '-': tidak ada yang dikirimi.
    if (!phone || String(phone).replace(/\D/g, '').length < 8) return null;
    const info = ins.run(event, refCode || null, phone, body, cfg.WA_PROVIDER);
    if (!scheduled) {
      scheduled = true;
      setImmediate(() => { scheduled = false; flush().catch(() => {}); });
    }
    return Number(info.lastInsertRowid);
  }

  async function sendFonnte(n) {
    if (!cfg.FONNTE_TOKEN) throw new Error('FONNTE_TOKEN belum diisi');
    const res = await fetchImpl('https://api.fonnte.com/send', {
      method: 'POST',
      headers: { Authorization: cfg.FONNTE_TOKEN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ target: n.to_phone, message: n.body, countryCode: '62' }).toString(),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.status === false) throw new Error(String(data.reason || data.detail || `HTTP ${res.status}`).slice(0, 200));
  }

  async function flush() {
    if (running) return;
    running = true;
    try {
      const rows = db.prepare(`SELECT * FROM notifications WHERE status = 'queued' AND attempts < ? ORDER BY id LIMIT 25`).all(MAX_ATTEMPTS);
      for (const n of rows) {
        if (n.provider !== 'fonnte') {
          db.prepare("UPDATE notifications SET status = 'logged' WHERE id = ?").run(n.id);
          continue;
        }
        db.prepare('UPDATE notifications SET attempts = attempts + 1 WHERE id = ?').run(n.id);
        try {
          await sendFonnte(n);
          db.prepare("UPDATE notifications SET status = 'sent', sent_at = datetime('now'), error = NULL WHERE id = ?").run(n.id);
        } catch (err) {
          const failed = n.attempts + 1 >= MAX_ATTEMPTS;
          db.prepare('UPDATE notifications SET status = ?, error = ? WHERE id = ?')
            .run(failed ? 'failed' : 'queued', String(err.message || err).slice(0, 200), n.id);
        }
      }
    } finally {
      running = false;
    }
  }

  function list({ limit = 100, ref } = {}) {
    const lim = Math.min(Math.max(Number(limit) || 100, 1), 300);
    if (ref) return db.prepare('SELECT * FROM notifications WHERE ref_code = ? ORDER BY id DESC LIMIT ?').all(String(ref), lim);
    return db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT ?').all(lim);
  }

  return { queue, flush, list, provider: cfg.WA_PROVIDER };
}

module.exports = { createNotifier };
