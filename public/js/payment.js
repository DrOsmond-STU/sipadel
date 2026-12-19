/* Panel pembayaran otomatis (QRIS & Virtual Account) — dipakai di halaman pesanan dan pesanan restoran. */
(function () {
  'use strict';
  const { esc, rupiah, api, parseUtc } = SP;

  const METHODS = {
    qris: { name: 'QRIS', sub: 'GoPay, OVO, DANA, ShopeePay, LinkAja & semua m-banking', badge: 'QRIS' },
    va_bca: { name: 'BCA Virtual Account', sub: 'BCA mobile, KlikBCA, ATM BCA', badge: 'BCA' },
    va_bni: { name: 'BNI Virtual Account', sub: 'BNI Mobile Banking, ATM BNI', badge: 'BNI' },
    va_bri: { name: 'BRI Virtual Account (BRIVA)', sub: 'BRImo, ATM BRI', badge: 'BRI' },
    va_mandiri: { name: 'Mandiri Bill Payment', sub: "Livin' by Mandiri, ATM Mandiri", badge: 'MDR' },
    va_permata: { name: 'Permata Virtual Account', sub: 'PermataMobile X, ATM Permata, ATM Bersama', badge: 'PMT' },
  };

  const STEPS = {
    qris: ['Buka aplikasi e-wallet atau m-banking apa pun yang mendukung QRIS.', 'Pilih menu Scan / Bayar, lalu pindai kode QR di atas.', 'Pastikan nominal sesuai, lalu konfirmasi pembayaran.'],
    va_bca: ['Buka BCA mobile → m-Transfer → BCA Virtual Account.', 'Masukkan nomor Virtual Account di atas.', 'Periksa nama & nominal, lalu masukkan PIN.'],
    va_bni: ['Buka BNI Mobile Banking → Transfer → Virtual Account Billing.', 'Masukkan nomor Virtual Account di atas.', 'Periksa tagihan, lalu konfirmasi dengan password transaksi.'],
    va_bri: ['Buka BRImo → Pembayaran → BRIVA.', 'Masukkan nomor BRIVA di atas.', 'Periksa tagihan, lalu masukkan PIN.'],
    va_mandiri: ["Buka Livin' by Mandiri → Bayar → Multipayment / e-Commerce.", 'Pilih penyedia jasa dengan kode perusahaan di atas, lalu masukkan kode bayar.', 'Periksa tagihan, lalu konfirmasi dengan PIN.'],
    va_permata: ['Buka PermataMobile X → Pembayaran Tagihan → Virtual Account.', 'Masukkan nomor Virtual Account di atas.', 'Periksa tagihan, lalu konfirmasi pembayaran.'],
  };

  function grouped(n) { return String(n || '').replace(/(\d{4})(?=\d)/g, '$1 '); }

  /**
   * el      : wadah panel
   * opts    : { code, auth: { t } | { phone }, amount, onPaid(status) }
   * Mengembalikan fungsi untuk menghentikan pemantauan.
   */
  SP.paymentPanel = function paymentPanel(el, opts) {
    let stopPoll = null;
    let countdown = null;
    let choosing = false;
    let current = null;
    const cfgP = SP.getConfig();

    const body = (extra = {}) => ({ code: opts.code, ...opts.auth, ...extra });
    const stop = () => { if (stopPoll) stopPoll(); stopPoll = null; clearInterval(countdown); };

    async function refresh() {
      const st = await api('/payments/status', { body: body() });
      if (!document.body.contains(el)) { stop(); return; }
      if (st.paid) { stop(); opts.onPaid && opts.onPaid(st); return; }
      if (['expired', 'cancelled'].includes(st.status)) { stop(); opts.onPaid && opts.onPaid(st); return; }
      const changed = !current || !st.payment || st.payment.id !== current.id || st.payment.status !== current.status;
      current = st.payment && st.payment.status === 'pending' ? st.payment : null;
      if (changed && !choosing) render();
    }

    async function render() {
      const cfg = await cfgP;
      clearInterval(countdown);
      if (!current || choosing) {
        el.innerHTML = `
          <h3 style="margin-bottom:.25rem">Pilih metode pembayaran</h3>
          <p class="small muted" style="margin-top:0">Status lunas terdeteksi otomatis — tidak perlu kirim bukti transfer.</p>
          <div class="pay-methods">${cfg.payment_methods.map((m) => `
            <button type="button" class="pay-method" data-m="${m}">
              <span class="pm-badge pm-${m}">${esc(METHODS[m]?.badge || m)}</span>
              <span><b>${esc(METHODS[m]?.name || m)}</b><small>${esc(METHODS[m]?.sub || '')}</small></span>
              ${m === 'qris' ? '<span class="tag teal">Paling cepat</span>' : ''}
            </button>`).join('')}</div>
          ${current ? '<button type="button" class="btn btn-outline btn-sm" data-act="back" style="margin-top:.75rem">← Kembali ke tagihan</button>' : ''}
          <div class="pay-msg"></div>`;
        return;
      }
      const p = current;
      const m = METHODS[p.method] || { name: p.method };
      el.innerHTML = `
        <div class="pay-head">
          <div><div class="small muted">Bayar dengan</div><b>${esc(m.name)}</b></div>
          <div style="text-align:right"><div class="small muted">Total tagihan</div><b class="pay-amount">${rupiah(p.amount)}</b></div>
        </div>
        ${p.qr_svg ? `<div class="qr-box" aria-label="Kode QRIS">${p.qr_svg}</div>
          <p class="center small muted" style="margin:.5rem 0 0">Pindai dengan aplikasi e-wallet / m-banking</p>` : `
          ${p.biller_code ? `<div class="va-row"><span class="small muted">Kode perusahaan</span><div class="va-num">${esc(p.biller_code)}
            <button type="button" class="btn btn-outline btn-sm" data-copy="${esc(p.biller_code)}">Salin</button></div></div>` : ''}
          <div class="va-row"><span class="small muted">${p.biller_code ? 'Kode bayar' : 'Nomor Virtual Account'}</span>
            <div class="va-num">${esc(grouped(p.va_number))}<button type="button" class="btn btn-outline btn-sm" data-copy="${esc(p.va_number)}">Salin</button></div></div>`}
        <div class="pay-wait"><span class="pulse-dot"></span> Menunggu pembayaran · <span class="pay-cd">…</span></div>
        <ol class="pay-steps">${(STEPS[p.method] || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
        <div class="pay-actions">
          <button type="button" class="btn btn-outline btn-sm" data-act="check">Saya sudah bayar, cek status</button>
          <button type="button" class="btn btn-outline btn-sm" data-act="change">Ganti metode</button>
        </div>
        ${p.simulation ? `<div class="sim-box">
          <div class="small"><b>Mode demo.</b> Belum terhubung ke payment gateway sungguhan, jadi QR/VA di atas tidak bisa dibayar. Tekan tombol ini untuk meniru notifikasi lunas dari bank.</div>
          <button type="button" class="btn btn-accent btn-sm" data-act="simulate">Simulasikan pembayaran berhasil</button></div>` : ''}
        <div class="pay-msg"></div>`;
      const cd = el.querySelector('.pay-cd');
      const exp = parseUtc(p.expires_at).getTime();
      const tick = () => {
        const left = exp - Date.now();
        if (left <= 0) { cd.textContent = 'batas waktu habis'; clearInterval(countdown); refresh().catch(() => {}); return; }
        cd.textContent = `sisa ${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;
      };
      tick();
      countdown = setInterval(tick, 1000);
    }

    el.addEventListener('click', async (e) => {
      const msg = () => el.querySelector('.pay-msg');
      const mBtn = e.target.closest('[data-m]');
      if (mBtn) {
        el.querySelectorAll('[data-m]').forEach((b) => { b.disabled = true; });
        mBtn.classList.add('loading-btn');
        try {
          const r = await api('/payments/start', { body: body({ method: mBtn.dataset.m }) });
          current = r.payment; choosing = false;
          render();
          startPolling();
        } catch (err) {
          msg().innerHTML = SP.errorHtml(err);
          el.querySelectorAll('[data-m]').forEach((b) => { b.disabled = false; });
          mBtn.classList.remove('loading-btn');
        }
        return;
      }
      const copy = e.target.closest('[data-copy]');
      if (copy) {
        try { await navigator.clipboard.writeText(copy.dataset.copy); SP.toast('Disalin'); } catch { SP.toast(copy.dataset.copy); }
        return;
      }
      const act = e.target.closest('[data-act]');
      if (!act) return;
      if (act.dataset.act === 'change') { choosing = true; render(); return; }
      if (act.dataset.act === 'back') { choosing = false; render(); return; }
      act.disabled = true;
      try {
        if (act.dataset.act === 'simulate') {
          await api('/payments/simulate', { body: body() });
        }
        await refresh();
        if (act.dataset.act === 'check' && document.body.contains(act)) SP.toast('Pembayaran belum diterima. Status diperbarui otomatis.');
      } catch (err) { if (msg()) msg().innerHTML = SP.errorHtml(err); }
      act.disabled = false;
    });

    function startPolling() {
      if (!stopPoll) stopPoll = SP.live(refresh, 4000);
    }

    el.innerHTML = SP.loadingHtml('Memuat pembayaran…');
    refresh().then(() => { if (current) startPolling(); else render(); }).catch((err) => { el.innerHTML = SP.errorHtml(err); });
    return stop;
  };
})();
