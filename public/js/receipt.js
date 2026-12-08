/* Tampilan bukti booking + panel pembayaran/pembatalan (dipakai di booking & cek-booking) */
(function () {
  'use strict';
  const { esc, rupiah, hh, fmtDate, fmtDateTime, parseUtc, api, statusTag, PAYMENT_LABEL } = SP;
  let timer;

  SP.renderReceipt = async function renderReceipt(el, booking, phone) {
    clearInterval(timer);
    const cfg = await SP.getConfig();
    const b = booking;
    const items = [];
    if (b.court_name) items.push([`Sewa ${b.court_name} (${b.end_hour - b.start_hour} jam)`, b.court_amount]);
    if (b.coach_name) items.push([`Pelatih ${b.coach_name} (${b.end_hour - b.start_hour} jam)`, b.coach_amount]);
    for (const e of b.equipment) items.push([`${e.icon || ''} ${e.name} × ${e.qty}`, e.subtotal]);

    const payable = b.status === 'pending';
    const methods = cfg.payment_methods.map((m, i) => `
      <label class="optcard ${i === 0 ? 'selected' : ''}" style="margin:0">
        <input type="radio" name="pm" value="${m}" ${i === 0 ? 'checked' : ''}><span class="title">${esc(PAYMENT_LABEL[m] || m)}</span>
      </label>`).join('');

    el.innerHTML = `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;margin-bottom:1rem">
          <h2 style="margin:0;font-size:1.4rem">Bukti Booking</h2>${statusTag(b.status)}
        </div>
        <div class="code-box" style="margin-bottom:1.25rem">${esc(b.code)}</div>
        ${payable ? `<div class="alert alert-warn">Selesaikan pembayaran sebelum <b id="exp-at">${fmtDateTime(b.expires_at)}</b> (<span id="countdown">…</span>). Jika lewat, booking otomatis batal dan slot dilepas.</div>` : ''}
        ${b.status === 'paid' ? '<div class="alert alert-ok">Pembayaran diterima. Tunjukkan kode booking ini di kasir saat datang. Datang 15 menit lebih awal untuk pemanasan 💪</div>' : ''}
        <dl class="kv">
          <dt>Cabang</dt><dd>${esc(b.branch_name)}<div class="small muted" style="font-weight:400">${esc(b.branch_address)}</div></dd>
          <dt>Tanggal</dt><dd>${fmtDate(b.date)}</dd>
          <dt>Jam</dt><dd>${hh(b.start_hour)} – ${hh(b.end_hour)} (${b.end_hour - b.start_hour} jam)</dd>
          <dt>Lapangan</dt><dd>${b.court_name ? esc(b.court_name) : '<span class="muted">Tanpa sewa lapangan</span>'}${b.related_code ? `<div class="small muted">Terkait booking ${esc(b.related_code)}</div>` : ''}</dd>
          <dt>Pelatih</dt><dd>${b.coach_name ? esc(b.coach_name) : '<span class="muted">—</span>'}</dd>
          <dt>Pemesan</dt><dd>${esc(b.customer_name)} · ${esc(b.customer_phone)}${b.customer_email ? ' · ' + esc(b.customer_email) : ''}</dd>
          <dt>Jumlah pemain</dt><dd>${b.players} orang</dd>
          ${b.notes ? `<dt>Catatan</dt><dd>${esc(b.notes)}</dd>` : ''}
          ${b.payment_method ? `<dt>Pembayaran</dt><dd>${esc(PAYMENT_LABEL[b.payment_method] || b.payment_method)} · ${fmtDateTime(b.paid_at)}</dd>` : ''}
        </dl>
        <div class="summary" style="position:static;margin-top:1.25rem">
          ${items.map(([l, a]) => `<div class="line"><span>${esc(l)}</span><span>${rupiah(a)}</span></div>`).join('')}
          <div class="line total"><span>Total</span><span>${rupiah(b.total_amount)}</span></div>
        </div>
      </div>

      ${payable && cfg.payment_simulation ? `
      <div class="card no-print" style="margin-top:1rem">
        <h3>Pembayaran</h3>
        <p class="small muted">Mode demo: pembayaran disimulasikan. Pada versi produksi, bagian ini terhubung ke payment gateway (Midtrans/Xendit) untuk QRIS, Virtual Account, dan e-wallet.</p>
        <div class="optcards" id="pm" style="margin-bottom:1rem">${methods}</div>
        <button class="btn btn-primary btn-block" id="pay-btn">Bayar ${rupiah(b.total_amount)}</button>
      </div>` : ''}

      <div class="no-print" style="display:flex;gap:.5rem;flex-wrap:wrap;margin-top:1rem">
        <button class="btn btn-outline" onclick="window.print()">🖨️ Cetak / Simpan PDF</button>
        <a class="btn btn-outline" target="_blank" rel="noopener" href="https://wa.me/${esc(b.branch_whatsapp)}?text=${encodeURIComponent(`Halo ${b.branch_name}, saya ingin menanyakan booking ${b.code}.`)}">💬 Hubungi cabang</a>
        ${['pending', 'paid'].includes(b.status) ? '<button class="btn btn-danger" id="cancel-btn">Batalkan booking</button>' : ''}
      </div>
      <div id="receipt-msg" style="margin-top:1rem"></div>`;

    const msg = el.querySelector('#receipt-msg');
    const pm = el.querySelector('#pm');
    if (pm) {
      pm.addEventListener('change', () => pm.querySelectorAll('.optcard').forEach((c) => c.classList.toggle('selected', c.querySelector('input').checked)));
    }
    const payBtn = el.querySelector('#pay-btn');
    if (payBtn) {
      payBtn.addEventListener('click', async () => {
        payBtn.disabled = true;
        try {
          const method = el.querySelector('input[name="pm"]:checked').value;
          const updated = await api(`/bookings/${encodeURIComponent(b.code)}/pay`, { body: { phone, method } });
          SP.toast('Pembayaran berhasil 🎉');
          SP.renderReceipt(el, updated, phone);
        } catch (err) { msg.innerHTML = SP.errorHtml(err); payBtn.disabled = false; }
      });
    }
    const cancelBtn = el.querySelector('#cancel-btn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', async () => {
        const note = b.status === 'paid' ? '\n\nBooking sudah dibayar: dana dikembalikan sesuai kebijakan refund cabang.' : '';
        if (!confirm(`Batalkan booking ${b.code}?${note}`)) return;
        cancelBtn.disabled = true;
        try {
          const updated = await api(`/bookings/${encodeURIComponent(b.code)}/cancel`, { body: { phone } });
          SP.toast('Booking dibatalkan');
          SP.renderReceipt(el, updated, phone);
        } catch (err) { msg.innerHTML = SP.errorHtml(err); cancelBtn.disabled = false; }
      });
    }

    if (payable && b.expires_at) {
      const exp = parseUtc(b.expires_at).getTime();
      const cd = el.querySelector('#countdown');
      const tick = () => {
        const left = exp - Date.now();
        if (left <= 0) {
          clearInterval(timer);
          cd.textContent = 'waktu habis';
          if (payBtn) payBtn.disabled = true;
          return;
        }
        const m = Math.floor(left / 60000);
        const s = Math.floor((left % 60000) / 1000);
        cd.textContent = `sisa ${m}:${String(s).padStart(2, '0')}`;
      };
      tick();
      timer = setInterval(tick, 1000);
    }
  };
})();
