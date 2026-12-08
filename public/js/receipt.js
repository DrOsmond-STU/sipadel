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

      ${b.court_name && ['pending', 'paid'].includes(b.status) || (b.fnb_orders || []).length ? `
      <div class="card no-print" style="margin-top:1rem">
        <h3>🍽️ Makanan & Minuman</h3>
        ${(b.fnb_orders || []).length ? `<div class="table-wrap" style="margin:.5rem 0 1rem"><table class="data"><tbody>
          ${b.fnb_orders.map((o) => `<tr><td><b>${esc(o.code)}</b><div class="small muted">${o.serve_hour != null ? 'Diantar ' + hh(o.serve_hour) : 'Segera'}</div></td>
            <td>${SP.fnbStatusTag(o.status)} ${SP.payTag(o.payment_status)}</td><td class="num">${rupiah(o.total)}</td>
            <td><a class="btn btn-outline btn-sm" href="/cek-booking?code=${encodeURIComponent(o.code)}">Lihat</a></td></tr>`).join('')}
          </tbody></table></div>` : '<p class="small muted">Pesan makanan & minuman dari restoran cabang, diantar ke lapangan saat jam main Anda.</p>'}
        ${b.court_name && ['pending', 'paid'].includes(b.status) ? `<a class="btn btn-accent" href="/restoran?c=${esc(b.branch_slug)}&booking=${encodeURIComponent(b.code)}">+ Pesan F&B antar ke ${esc(b.court_name)}</a>` : ''}
      </div>` : ''}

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

  // ------------------------------------------------------------ pesanan F&B
  const STEPS = ['received', 'preparing', 'ready', 'served'];

  SP.renderFnbReceipt = async function renderFnbReceipt(el, order, phone) {
    clearInterval(timer);
    const cfg = await SP.getConfig();
    const o = order;
    const step = STEPS.indexOf(o.status);
    const payable = o.payment_status === 'unpaid' && o.status !== 'cancelled';
    const when = o.serve_hour != null ? `${fmtDate(o.order_date)}, ${hh(o.serve_hour)}` : 'Segera (± 15–20 menit)';
    const where = o.service_type === 'court' ? `Diantar ke ${esc(o.court_name || 'lapangan')}${o.booking_code ? ` · booking ${esc(o.booking_code)}` : ''}`
      : o.service_type === 'dine_in' ? `Makan di restoran${o.table_no ? ` · meja ${esc(o.table_no)}` : ''}` : 'Bawa pulang (ambil di kasir restoran)';
    const methods = cfg.payment_methods.map((m, i) => `
      <label class="optcard ${i === 0 ? 'selected' : ''}" style="margin:0">
        <input type="radio" name="fpm" value="${m}" ${i === 0 ? 'checked' : ''}><span class="title">${esc(PAYMENT_LABEL[m] || m)}</span>
      </label>`).join('');

    el.innerHTML = `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;margin-bottom:1rem">
          <h2 style="margin:0;font-size:1.4rem">Pesanan Restoran</h2>
          <div style="display:flex;gap:.4rem">${SP.fnbStatusTag(o.status)} ${SP.payTag(o.payment_status)}</div>
        </div>
        <div class="code-box" style="margin-bottom:.5rem">${esc(o.code)}</div>
        ${o.status === 'cancelled' ? '<div class="alert alert-error" style="margin-top:1rem">Pesanan ini dibatalkan.</div>' : `
        <div class="tracker">${STEPS.map((s, i) => `<div data-ico="${SP.FNB_STATUS[s][2]}" class="${i < step ? 'done' : ''} ${i === step ? 'done current' : ''}">${esc(SP.FNB_STATUS[s][0])}</div>`).join('')}</div>`}
        ${o.status === 'ready' ? `<div class="alert alert-ok">Pesanan siap! ${o.service_type === 'takeaway' ? 'Silakan ambil di kasir restoran.' : o.service_type === 'court' ? 'Pelayan sedang mengantar ke lapangan Anda.' : 'Pelayan segera mengantar ke meja Anda.'}</div>` : ''}
        <dl class="kv">
          <dt>Restoran</dt><dd>${esc(o.restaurant_name)}<div class="small muted" style="font-weight:400">${esc(o.branch_name)}</div></dd>
          <dt>Penyajian</dt><dd>${where}</dd>
          <dt>Waktu</dt><dd>${when}</dd>
          <dt>Pemesan</dt><dd>${esc(o.customer_name)} · ${esc(o.customer_phone)}</dd>
          ${o.notes ? `<dt>Catatan</dt><dd>${esc(o.notes)}</dd>` : ''}
          <dt>Dipesan</dt><dd>${fmtDateTime(o.created_at)}</dd>
          ${o.payment_method ? `<dt>Pembayaran</dt><dd>${esc(PAYMENT_LABEL[o.payment_method] || o.payment_method)} · ${fmtDateTime(o.paid_at)}</dd>` : ''}
        </dl>
        <div class="summary" style="position:static;margin-top:1.25rem">
          ${o.items.map((i) => `<div class="line"><span>${esc(i.name)} × ${i.qty}</span><span>${rupiah(i.subtotal)}</span></div>`).join('')}
          <div class="line" style="border-top:1px solid var(--line);margin-top:.35rem"><span>Subtotal</span><span>${rupiah(o.subtotal)}</span></div>
          <div class="line muted"><span>Biaya layanan</span><span>${rupiah(o.service_charge)}</span></div>
          <div class="line muted"><span>Pajak restoran (PB1)</span><span>${rupiah(o.tax)}</span></div>
          <div class="line total"><span>Total</span><span>${rupiah(o.total)}</span></div>
        </div>
      </div>

      ${payable && cfg.payment_simulation ? `
      <div class="card no-print" style="margin-top:1rem">
        <h3>Pembayaran</h3>
        <p class="small muted">Bayar sekarang secara online, atau bayar di kasir restoran dengan menyebutkan kode pesanan. (Mode demo: pembayaran online disimulasikan.)</p>
        <div class="optcards" id="fpm" style="margin-bottom:1rem">${methods}</div>
        <button class="btn btn-primary btn-block" id="fpay-btn">Bayar ${rupiah(o.total)}</button>
      </div>` : ''}

      <div class="no-print" style="display:flex;gap:.5rem;flex-wrap:wrap;margin-top:1rem">
        <a class="btn btn-outline" href="/restoran?c=${esc(o.branch_slug)}${o.booking_code ? '&booking=' + encodeURIComponent(o.booking_code) : ''}">+ Pesan lagi</a>
        <button class="btn btn-outline" onclick="window.print()">🖨️ Cetak</button>
        <a class="btn btn-outline" target="_blank" rel="noopener" href="https://wa.me/${esc(o.branch_whatsapp)}?text=${encodeURIComponent(`Halo ${o.restaurant_name}, saya ingin menanyakan pesanan ${o.code}.`)}">💬 Hubungi restoran</a>
        ${o.status === 'received' ? '<button class="btn btn-danger" id="fcancel-btn">Batalkan pesanan</button>' : ''}
      </div>
      <div id="fnb-msg" style="margin-top:1rem"></div>`;

    const msg = el.querySelector('#fnb-msg');
    const pm = el.querySelector('#fpm');
    if (pm) pm.addEventListener('change', () => pm.querySelectorAll('.optcard').forEach((c) => c.classList.toggle('selected', c.querySelector('input').checked)));
    const payBtn = el.querySelector('#fpay-btn');
    if (payBtn) {
      payBtn.addEventListener('click', async () => {
        payBtn.disabled = true;
        try {
          const method = el.querySelector('input[name="fpm"]:checked').value;
          const updated = await api(`/fnb/orders/${encodeURIComponent(o.code)}/pay`, { body: { phone, method } });
          SP.toast('Pembayaran berhasil 🎉');
          SP.renderFnbReceipt(el, updated, phone);
        } catch (err) { msg.innerHTML = SP.errorHtml(err); payBtn.disabled = false; }
      });
    }
    const cancelBtn = el.querySelector('#fcancel-btn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', async () => {
        const note = o.payment_status === 'paid' ? '\n\nPesanan sudah dibayar: dana dikembalikan sesuai kebijakan restoran.' : '';
        if (!confirm(`Batalkan pesanan ${o.code}?${note}`)) return;
        cancelBtn.disabled = true;
        try {
          const updated = await api(`/fnb/orders/${encodeURIComponent(o.code)}/cancel`, { body: { phone } });
          SP.toast('Pesanan dibatalkan');
          SP.renderFnbReceipt(el, updated, phone);
        } catch (err) { msg.innerHTML = SP.errorHtml(err); cancelBtn.disabled = false; }
      });
    }

    // Pantau status dapur selama pesanan masih berjalan.
    if (['received', 'preparing', 'ready'].includes(o.status)) {
      timer = setInterval(async () => {
        if (document.hidden || !document.body.contains(el)) return;
        try {
          const fresh = await api('/fnb/orders/lookup', { body: { code: o.code, phone } });
          if (fresh.status !== o.status || fresh.payment_status !== o.payment_status) {
            if (fresh.status !== o.status) SP.toast(`Status pesanan: ${SP.FNB_STATUS[fresh.status][0]}`);
            SP.renderFnbReceipt(el, fresh, phone);
          }
        } catch { /* coba lagi pada putaran berikutnya */ }
      }, 20000);
    }
  };
})();
