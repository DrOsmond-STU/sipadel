/* SiPadel back office: admin, manajer cabang, kasir & finance. Menu mengikuti hak akses peran. */
(async function () {
  const { api, esc, rupiah, hh, fmtDate, fmtDateTime, statusTag } = SP;
  const $ = (id) => document.getElementById(id);
  const cfg = await SP.getConfig();
  let token = localStorage.getItem('sipadel_admin');
  let me = null;
  let perms = new Set();
  let meta = null;
  const can = (p) => perms.has(p);

  // ------------------------------------------------------------- utilitas
  const call = (path, body, method) => api(path, { token, body, method }).catch((err) => {
    if (err.status === 401) { localStorage.removeItem('sipadel_admin'); token = null; boot(); }
    throw err;
  });
  const num = (n) => Number(n || 0).toLocaleString('id-ID');
  const acct = (n) => (n < 0 ? `(${num(-n)})` : num(n));
  const pct = (n) => `${Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`;
  const monthStart = (d) => `${d.slice(0, 7)}-01`;
  const opt = (v, l, sel) => `<option value="${esc(v)}" ${String(v) === String(sel) ? 'selected' : ''}>${esc(l)}</option>`;
  const hoursOpts = (from, to, sel) => { let s = ''; for (let h = from; h <= to; h++) s += opt(h, hh(h), sel); return s; };
  const params = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();
  const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const METHOD = { cash: 'Tunai', edc: 'EDC (kartu)', qris: 'QRIS kasir', transfer: 'Transfer', kasir: 'Kasir', simulation: 'Simulasi', ...SP.PAYMENT_LABEL };
  const methodLabel = (m) => (m ? esc(METHOD[m] || m) : '—');

  function downloadCsv(name, rows) {
    const csv = rows.map((r) => r.map((c) => {
      const v = c == null ? '' : String(c);
      return /[",;\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    }).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // Dialog
  const dlg = $('dlg');
  function openDialog(title, html, wide) {
    $('dlg-title').textContent = title;
    $('dlg-body').innerHTML = html;
    dlg.classList.toggle('wide', !!wide);
    if (!dlg.open) dlg.showModal();
    return $('dlg-body');
  }
  const closeDialog = () => dlg.open && dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) closeDialog(); });

  // ------------------------------------------------------------- state
  const st = {
    view: 'dashboard', branch: '', date: cfg.today, month: cfg.today.slice(0, 7),
    from: monthStart(cfg.today), to: cfg.today, calMode: 'day', finTab: 'pnl',
  };
  const branches = () => meta.branches;
  const branchName = (slug) => (branches().find((b) => b.slug === slug) || {}).name || 'Semua cabang';
  const fixedBranch = () => (me.branch ? me.branch.slug : null);
  /** Cabang untuk tampilan yang butuh satu cabang (kalender, master, blokir). */
  const oneBranch = () => fixedBranch() || st.branch || branches()[0].slug;

  // ------------------------------------------------------------- menu
  const SECTIONS = [
    { group: 'Operasional' },
    { id: 'dashboard', label: 'Dashboard', icon: '◧', perm: 'dashboard', sub: 'Ringkasan harian semua layanan' },
    { id: 'kalender', label: 'Kalender & walk-in', icon: '▦', perm: 'calendar.view', sub: 'Papan jadwal per lapangan. Ketuk slot kosong untuk walk-in.' },
    { id: 'booking', label: 'Booking', icon: '☰', perm: 'bookings.view', sub: 'Daftar booking lapangan, pelatih & alat' },
    { id: 'transaksi', label: 'Transaksi & refund', icon: '⇄', perm: 'transactions.view', sub: 'Status pembayaran, pembatalan, dan pengembalian dana' },
    { id: 'checkin', label: 'Check-in', icon: '✓', perm: 'checkin', sub: 'Pindai atau ketik kode e-tiket' },
    { id: 'restoran', label: 'Pesanan restoran', icon: '◔', perm: 'fnb', sub: 'Papan dapur & pesanan F&B' },
    { id: 'menu', label: 'Stok menu', icon: '≡', perm: 'menu', sub: 'Tandai menu yang habis' },
    { id: 'wa', label: 'WhatsApp', icon: '✉', perm: 'wa', sub: 'Log notifikasi ke pelanggan' },
    { group: 'Master data' },
    { id: 'master', label: 'Lapangan & tarif', icon: '▤', perm: 'master', sub: 'Lapangan, tarif normal/peak, jam operasional, pelatih & alat' },
    { id: 'libur', label: 'Hari libur & tutup', icon: '☼', perm: 'calendar.edit', sub: 'Hari libur (tarif peak) dan hari cabang tutup' },
    { id: 'blokir', label: 'Blokir & maintenance', icon: '⊘', perm: 'blocks', sub: 'Tutup slot untuk maintenance, event, atau sewa privat' },
    { group: 'Laporan' },
    { id: 'laporan', label: 'Pendapatan & okupansi', icon: '▥', perm: 'reports', sub: 'Pendapatan per layanan dan tingkat keterisian lapangan' },
    { id: 'keuangan', label: 'Laporan keuangan', icon: '∑', perm: 'finance.view', sub: 'Laba rugi, neraca, arus kas — per cabang & konsolidasi' },
    { group: 'Pengaturan' },
    { id: 'pengguna', label: 'Pengguna & peran', icon: '☺', perm: 'users', sub: 'Akun staf dan hak akses tiap peran' },
    { id: 'audit', label: 'Log aktivitas', icon: '⌚', perm: 'audit', sub: 'Jejak perubahan oleh staf' },
    { id: 'akun', label: 'Akun saya', icon: '⚙', perm: null, sub: 'Ganti password' },
  ];
  const visible = () => SECTIONS.filter((s) => !s.id || !s.perm || can(s.perm))
    .filter((s, i, arr) => s.id || (arr[i + 1] && arr[i + 1].id));

  function renderNav() {
    $('nav').innerHTML = visible().map((s) => (s.id
      ? `<a href="#${s.id}" data-view="${s.id}" class="${st.view === s.id ? 'active' : ''}"><span class="ico" aria-hidden="true">${s.icon}</span>${esc(s.label)}<span class="badge" id="badge-${s.id}"></span></a>`
      : `<div class="grp">${esc(s.group)}</div>`)).join('');
  }

  // ------------------------------------------------------------- kontrol atas
  /**
   * opts.branch: 'one' | 'all' | false ; opts.date ; opts.period ; opts.month
   */
  function controls(opts, onChange) {
    const parts = [];
    if (opts.branch) {
      const fixed = fixedBranch();
      const list = branches().filter((b) => !fixed || b.slug === fixed);
      const cur = fixed || (opts.branch === 'one' ? oneBranch() : st.branch);
      parts.push(`<label class="ctl"><span>Cabang</span><select id="c-branch" ${fixed ? 'disabled' : ''}>
        ${opts.branch === 'all' && !fixed ? opt('', opts.allLabel || 'Semua cabang', cur) : ''}${list.map((b) => opt(b.slug, b.name, cur)).join('')}</select></label>`);
    }
    if (opts.date) parts.push(`<label class="ctl"><span>Tanggal</span><input type="date" id="c-date" value="${st.date}"></label>`);
    if (opts.month) parts.push(`<label class="ctl"><span>Bulan</span><input type="month" id="c-month" value="${st.month}"></label>`);
    if (opts.period) {
      parts.push(`<label class="ctl"><span>${opts.asOf ? 'Per tanggal' : 'Dari'}</span><input type="date" id="c-from" value="${st.from}" ${opts.asOf ? 'hidden' : ''}>${opts.asOf ? `<input type="date" id="c-to" value="${st.to}">` : ''}</label>`);
      if (!opts.asOf) parts.push(`<label class="ctl"><span>Sampai</span><input type="date" id="c-to" value="${st.to}"></label>`);
      parts.push(`<label class="ctl"><span>Cepat</span><select id="c-preset">${opt('', 'Pilih periode…')}${opt('today', 'Hari ini')}${opt('7d', '7 hari terakhir')}${opt('mtd', 'Bulan ini')}${opt('lm', 'Bulan lalu')}${opt('ytd', 'Tahun ini')}</select></label>`);
    }
    if (opts.extra) parts.push(opts.extra);
    $('ctl').innerHTML = parts.join('');
    const ch = () => onChange();
    $('c-branch')?.addEventListener('change', (e) => { st.branch = e.target.value; ch(); });
    $('c-date')?.addEventListener('change', (e) => { st.date = e.target.value || cfg.today; ch(); });
    $('c-month')?.addEventListener('change', (e) => { st.month = e.target.value || cfg.today.slice(0, 7); ch(); });
    $('c-from')?.addEventListener('change', (e) => { st.from = e.target.value; ch(); });
    $('c-to')?.addEventListener('change', (e) => { st.to = e.target.value; ch(); });
    $('c-preset')?.addEventListener('change', (e) => {
      const t = cfg.today;
      const v = e.target.value;
      if (v === 'today') { st.from = t; st.to = t; }
      if (v === '7d') { st.from = SP.addDays(t, -6); st.to = t; }
      if (v === 'mtd') { st.from = monthStart(t); st.to = t; }
      if (v === 'lm') { const lmEnd = SP.addDays(monthStart(t), -1); st.from = monthStart(lmEnd); st.to = lmEnd; }
      if (v === 'ytd') { st.from = `${t.slice(0, 4)}-01-01`; st.to = t; }
      if ($('c-from')) $('c-from').value = st.from;
      if ($('c-to')) $('c-to').value = st.to;
      ch();
    });
  }

  // ------------------------------------------------------------- router
  const VIEWS = {};
  function go(view) {
    const allowed = visible().filter((s) => s.id);
    const s = allowed.find((x) => x.id === view) || allowed[0];
    st.view = s.id;
    if (location.hash !== '#' + s.id) history.replaceState(null, '', '#' + s.id);
    renderNav();
    $('view-title').textContent = s.label;
    $('view-sub').textContent = s.sub || '';
    $('ctl').innerHTML = '';
    $('view').innerHTML = SP.loadingHtml();
    document.querySelector('.bo-side').classList.remove('open');
    Promise.resolve(VIEWS[s.id]()).catch((err) => { $('view').innerHTML = SP.errorHtml(err); });
  }
  window.addEventListener('hashchange', () => token && me && go(location.hash.slice(1)));
  $('nav').addEventListener('click', (e) => {
    const a = e.target.closest('[data-view]');
    if (a) { e.preventDefault(); go(a.dataset.view); }
  });

  // ------------------------------------------------------------- login
  async function boot() {
    $('login').classList.toggle('hidden', !!token);
    $('app').classList.toggle('hidden', !token);
    if (!token) { me = null; return; }
    try {
      const r = await call('/admin/me');
      me = r.user; perms = new Set(r.perms);
      meta = await call('/admin/meta');
      $('me').innerHTML = `<div class="avatar">${esc(SP.initials(me.name))}</div><div><b>${esc(me.name)}</b>
        <div class="small muted">${esc(me.role_label)}${me.branch ? ` · ${esc(me.branch.name)}` : ' · semua cabang'}</div></div>
        <button class="btn btn-outline btn-sm" id="logout">Keluar</button>`;
      $('logout').addEventListener('click', async () => {
        try { await call('/admin/logout', {}); } catch { /* abaikan */ }
        localStorage.removeItem('sipadel_admin'); token = null; boot();
      });
      if (SP.qs('ci') && can('checkin')) { go('checkin'); return; }
      go(location.hash.slice(1) || 'dashboard');
    } catch (err) {
      if (err.status !== 401) $('view').innerHTML = SP.errorHtml(err);
    }
  }
  $('login').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/admin/login', { body: { username: $('un').value.trim(), password: $('pw').value } });
      token = r.token; localStorage.setItem('sipadel_admin', token);
      $('pw').value = ''; $('login-err').innerHTML = '';
      boot();
    } catch (err) { $('login-err').innerHTML = SP.errorHtml(err); }
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('.bo-menu-btn')) document.querySelector('.bo-side').classList.toggle('open');
  });

  // ============================================================== DASHBOARD
  VIEWS.dashboard = async () => {
    controls({ date: true }, () => VIEWS.dashboard());
    const s = await call('/admin/summary?date=' + st.date);
    const maxN = Math.max(1, ...s.next7.map((x) => x.n));
    $('view').innerHTML = `
      <div class="kpi">
        <div class="card"><span>Booking aktif — ${fmtDate(s.date, false)}</span><b>${s.totals.bookings}</b></div>
        <div class="card"><span>Pendapatan lapangan terbayar</span><b>${rupiah(s.totals.revenue)}</b></div>
        <div class="card"><span>Menunggu pembayaran</span><b class="warn">${s.totals.pending}</b></div>
        <div class="card"><span>Pendapatan booking bulan ${s.date.slice(0, 7)}</span><b>${rupiah(s.totals.month_revenue)}</b></div>
        <div class="card"><span>Pesanan restoran</span><b>${s.fnb.orders}</b></div>
        <div class="card"><span>Pesanan di dapur</span><b class="pink">${s.fnb.active}</b></div>
        <div class="card"><span>Penjualan F&amp;B terbayar</span><b>${rupiah(s.fnb.revenue)}</b></div>
        <div class="card"><span>F&amp;B belum dibayar</span><b class="warn">${rupiah(s.fnb.unpaid)}</b></div>
      </div>
      <div class="bo-grid2 wide-left">
        <section><h3>Per cabang</h3>
          <div class="table-wrap"><table class="data"><thead><tr><th>Cabang</th><th class="num">Booking</th><th class="num">Belum bayar</th><th class="num">Okupansi</th><th class="num">Pendapatan</th><th class="num">F&amp;B</th></tr></thead><tbody>
          ${s.branches.map((b) => `<tr><td><b>${esc(b.name)}</b></td><td class="num">${b.bookings}</td><td class="num">${b.pending}</td>
            <td class="num"><span class="meter"><i style="width:${Math.min(100, b.occupancy)}%"></i></span> ${b.occupancy}%</td>
            <td class="num">${rupiah(b.revenue)}</td><td class="num">${rupiah(b.fnb_revenue)}${b.fnb_active ? `<br><span class="tag amber">${b.fnb_active} di dapur</span>` : ''}</td></tr>`).join('')}
          </tbody></table></div></section>
        <section><h3>Booking 7 hari ke depan</h3>
          <div class="card bars7">${s.next7.length ? s.next7.map((x) => `<div class="b7" title="${fmtDate(x.date)}: ${x.n} booking">
            <span class="v">${x.n}</span><i style="height:${Math.round((x.n / maxN) * 100)}%"></i><span class="d">${SP.DAYS_SHORT[new Date(x.date + 'T00:00:00Z').getUTCDay()]} ${Number(x.date.slice(8))}</span></div>`).join('')
              : '<div class="empty">Belum ada booking.</div>'}</div>
          ${s.fnb.top_items && s.fnb.top_items.length ? `<p class="small muted" style="margin-top:.75rem">Menu terlaris hari itu: ${s.fnb.top_items.map((t) => `${esc(t.name)} (${t.qty})`).join(', ')}</p>` : ''}
          <div class="quick">${can('walkin') ? '<a class="btn btn-primary btn-sm" href="#kalender">+ Walk-in</a>' : ''}${can('checkin') ? '<a class="btn btn-outline btn-sm" href="#checkin">Check-in tiket</a>' : ''}${can('reports') ? '<a class="btn btn-outline btn-sm" href="#laporan">Laporan</a>' : ''}</div>
        </section>
      </div>`;
    const badge = $('badge-restoran'); if (badge) badge.textContent = s.fnb.active || '';
  };

  // ============================================================== KALENDER & WALK-IN
  let dayData = null;
  VIEWS.kalender = async () => {
    const extra = `<div class="seg" role="group" aria-label="Tampilan"><button type="button" data-mode="day" class="${st.calMode === 'day' ? 'on' : ''}">Harian</button><button type="button" data-mode="month" class="${st.calMode === 'month' ? 'on' : ''}">Bulanan</button></div>`;
    controls({ branch: 'one', date: st.calMode === 'day', month: st.calMode === 'month', extra }, () => VIEWS.kalender());
    $('ctl').querySelector('.seg').addEventListener('click', (e) => {
      const b = e.target.closest('[data-mode]'); if (!b) return;
      st.calMode = b.dataset.mode; if (st.calMode === 'month') st.month = st.date.slice(0, 7);
      VIEWS.kalender();
    });
    return st.calMode === 'month' ? calMonth() : calDay();
  };

  async function calMonth() {
    const m = await call('/admin/calendar/month?' + params({ branch: oneBranch(), month: st.month }));
    const first = new Date(m.month + '-01T00:00:00Z').getUTCDay();
    const lead = (first + 6) % 7; // Senin di kolom pertama
    const cells = [...Array(lead).fill(null), ...m.days];
    const tot = m.days.reduce((a, d) => ({ n: a.n + d.bookings, r: a.r + d.revenue, h: a.h + d.court_hours }), { n: 0, r: 0, h: 0 });
    $('view').innerHTML = `
      <p class="small muted">${esc(m.branch.name)} · ${tot.n} booking · ${tot.h} jam lapangan · ${rupiah(tot.r)} terbayar. Ketuk tanggal untuk membuka papan harian.</p>
      <div class="mcal"><div class="mh">Sen</div><div class="mh">Sel</div><div class="mh">Rab</div><div class="mh">Kam</div><div class="mh">Jum</div><div class="mh">Sab</div><div class="mh">Min</div>
      ${cells.map((d) => (!d ? '<div class="mc empty"></div>' : `<button type="button" class="mc ${d.closed ? 'closed' : ''} ${d.holiday ? 'holiday' : ''} ${d.date === cfg.today ? 'today' : ''}" data-date="${d.date}">
        <span class="dn">${Number(d.date.slice(8))}</span>
        ${d.closed ? '<span class="tag red">Tutup</span>' : d.holiday ? '<span class="tag amber">Libur</span>' : ''}
        ${d.note ? `<span class="note">${esc(d.note)}</span>` : ''}
        <span class="occ"><i style="width:${Math.min(100, d.occupancy)}%"></i></span>
        <span class="small">${d.bookings} booking · ${d.occupancy}%</span>
        ${d.pending ? `<span class="small warn">${d.pending} belum bayar</span>` : ''}
        ${d.blocks ? `<span class="small muted">${d.blocks} blokir</span>` : ''}
      </button>`)).join('')}</div>`;
    $('view').querySelector('.mcal').addEventListener('click', (e) => {
      const b = e.target.closest('[data-date]'); if (!b) return;
      st.date = b.dataset.date; st.calMode = 'day'; VIEWS.kalender();
    });
  }

  async function calDay() {
    const d = await call('/admin/calendar/day?' + params({ branch: oneBranch(), date: st.date }));
    dayData = d;
    const past = (h) => d.date < cfg.today || (d.now_hour != null && h < d.now_hour);
    const head = `<thead><tr><th class="rowhead">Lapangan</th>${d.hours.map((h) => `<th class="${d.peak.includes(h) ? 'peak' : ''} ${d.now_hour === h ? 'now' : ''}">${hh(h)}</th>`).join('')}</tr></thead>`;
    const rows = d.courts.map((c) => {
      let cells = '';
      for (let h = d.hours[0]; h <= d.hours[d.hours.length - 1];) {
        const b = c.bookings.find((x) => x.start_hour === h || (x.start_hour < h && x.end_hour > h && h === d.hours[0]));
        if (b) {
          const span = b.end_hour - h;
          cells += `<td colspan="${span}"><button type="button" class="bk ${b.status} ${b.checked_in_at ? 'in' : ''}" data-bk="${b.id}" title="${esc(b.code)} · ${esc(b.customer_name)}">
            <b>${esc(b.customer_name)}</b><span>${hh(b.start_hour)}–${hh(b.end_hour)}${b.source === 'walkin' ? ' · walk-in' : ''}${b.coach_name ? ' · ' + esc(b.coach_name) : ''}</span>
            <span>${b.status === 'pending' ? 'Belum bayar' : b.checked_in_at ? 'Sudah check-in' : b.status === 'completed' ? 'Selesai' : 'Lunas'}</span></button></td>`;
          h += span; continue;
        }
        const k = c.blocks.find((x) => (x.start_hour === h || (x.start_hour < h && h === d.hours[0])) && x.end_hour > h);
        if (k) {
          const span = Math.min(k.end_hour, d.hours[d.hours.length - 1] + 1) - h;
          cells += `<td colspan="${span}"><div class="blk" title="${esc(meta.block_kinds[k.kind] || k.kind)}: ${esc(k.reason || '')}"><b>${esc(meta.block_kinds[k.kind] || k.kind)}</b><span>${esc(k.reason || '')}</span></div></td>`;
          h += span; continue;
        }
        const free = !d.day.closed && !past(h) && can('walkin');
        cells += `<td>${free ? `<button type="button" class="free" data-court="${c.id}" data-h="${h}" aria-label="Walk-in ${esc(c.name)} ${hh(h)}">+</button>` : `<span class="na ${d.day.closed ? 'closed' : ''}">${d.day.closed ? '' : '·'}</span>`}</td>`;
        h += 1;
      }
      return `<tr><th class="rowhead">${esc(c.name)}<small>${rupiah(c.price_per_hour)} / ${rupiah(c.peak_price_per_hour)} peak</small></th>${cells}</tr>`;
    }).join('');
    const total = d.courts.reduce((s, c) => s + c.bookings.length, 0) + d.no_court.length;
    $('view').innerHTML = `
      ${d.day.closed ? `<div class="day-banner closed">Cabang tutup${d.day.note ? ` — ${esc(d.day.note)}` : ''}. Booking online & walk-in tidak bisa dibuat.</div>` : ''}
      ${d.day.holiday ? `<div class="day-banner holiday">Hari libur${d.day.note ? ` (${esc(d.day.note)})` : ''}: tarif peak berlaku seharian.</div>` : ''}
      <div class="bo-bar">
        <div class="legend small"><span><i class="lg paid"></i>Lunas</span><span><i class="lg pending"></i>Belum bayar</span><span><i class="lg in"></i>Check-in</span><span><i class="lg blk"></i>Blokir</span><span class="warn">Jam kuning = peak</span></div>
        <div class="acts">
          <button class="btn btn-outline btn-sm" id="day-prev" aria-label="Hari sebelumnya">‹</button>
          <button class="btn btn-outline btn-sm" id="day-today">Hari ini</button>
          <button class="btn btn-outline btn-sm" id="day-next" aria-label="Hari berikutnya">›</button>
          ${can('blocks') ? '<button class="btn btn-outline btn-sm" id="day-block">Blokir slot</button>' : ''}
          ${can('walkin') && !d.day.closed ? '<button class="btn btn-primary btn-sm" id="day-walkin">+ Walk-in</button>' : ''}
        </div>
      </div>
      <p class="small muted">${esc(d.branch.name)} · ${fmtDate(d.date)} · ${total} booking</p>
      <div class="sched-wrap"><table class="sched daygrid">${head}<tbody>${rows}</tbody></table></div>
      ${d.no_court.length ? `<h3>Sesi pelatih tanpa lapangan</h3><div class="table-wrap"><table class="data"><tbody>${d.no_court.map((b) => `<tr><td><b>${esc(b.code)}</b></td><td>${hh(b.start_hour)}–${hh(b.end_hour)}</td><td>${esc(b.coach_name || '')}</td><td>${esc(b.customer_name)}</td><td>${statusTag(b.status)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
    const v = $('view');
    $('day-prev').onclick = () => { st.date = SP.addDays(st.date, -1); VIEWS.kalender(); };
    $('day-next').onclick = () => { st.date = SP.addDays(st.date, 1); VIEWS.kalender(); };
    $('day-today').onclick = () => { st.date = cfg.today; VIEWS.kalender(); };
    if ($('day-walkin')) $('day-walkin').onclick = () => walkinDialog({});
    if ($('day-block')) $('day-block').onclick = () => blockDialog({ branch: d.branch.slug, date: d.date }, () => VIEWS.kalender());
    v.querySelector('.daygrid').addEventListener('click', (e) => {
      const f = e.target.closest('button.free');
      if (f) { walkinDialog({ court_id: Number(f.dataset.court), start: Number(f.dataset.h) }); return; }
      const b = e.target.closest('button.bk');
      if (b) bookingDialog(Number(b.dataset.bk));
    });
  }

  function bookingDialog(id) {
    const all = dayData.courts.flatMap((c) => c.bookings.map((b) => ({ ...b, court_name: c.name })));
    const b = all.find((x) => x.id === id); if (!b) return;
    const body = openDialog(b.code, `
      <dl class="kv">
        <dt>Pemesan</dt><dd>${esc(b.customer_name)}${b.customer_phone && b.customer_phone !== '-' ? ` · ${esc(b.customer_phone)}` : ''} · ${b.players} org</dd>
        <dt>Jadwal</dt><dd>${fmtDate(dayData.date)} · ${hh(b.start_hour)}–${hh(b.end_hour)} · ${esc(b.court_name)}</dd>
        ${b.coach_name ? `<dt>Pelatih</dt><dd>${esc(b.coach_name)}</dd>` : ''}
        <dt>Total</dt><dd>${rupiah(b.total_amount)} · ${methodLabel(b.payment_method)}</dd>
        <dt>Status</dt><dd>${statusTag(b.status)} ${b.checked_in_at ? `<span class="tag blue">check-in ${fmtDateTime(b.checked_in_at)}</span>` : ''}</dd>
        ${b.order_code ? `<dt>Pesanan</dt><dd>${esc(b.order_code)} · ${b.source === 'walkin' ? 'walk-in kasir' : 'online'}</dd>` : ''}
      </dl>
      <div class="acts" style="margin-top:1rem">
        ${b.status === 'paid' && !b.checked_in_at && dayData.date === cfg.today && can('checkin') ? `<button class="btn btn-primary btn-sm" data-ci="${esc(b.code)}">Check-in</button>` : ''}
        ${b.order_code && can('transactions.view') ? `<button class="btn btn-outline btn-sm" data-tx="${esc(b.order_code)}">Buka transaksi</button>` : ''}
      </div>`);
    body.onclick = async (e) => {
      const ci = e.target.closest('[data-ci]');
      if (ci) {
        ci.disabled = true;
        try { await call(`/admin/tickets/${ci.dataset.ci}/checkin`, {}); SP.toast(`${ci.dataset.ci} check-in ✓`); closeDialog(); VIEWS.kalender(); } catch (err) { SP.toast(err.message); ci.disabled = false; }
      }
      const tx = e.target.closest('[data-tx]');
      if (tx) txDialog('order', tx.dataset.tx, () => VIEWS.kalender());
    };
  }

  function walkinDialog({ court_id, start }) {
    const d = dayData;
    const startMin = d.now_hour != null ? Math.max(d.branch.open_hour, d.now_hour) : d.branch.open_hour;
    const s0 = start ?? startMin;
    const body = openDialog('Walk-in di kasir', `
      <form id="wf" class="form-grid">
        <div class="field"><label>Lapangan</label><select name="court">${d.courts.map((c) => opt(c.id, c.name, court_id)).join('')}</select></div>
        <div class="field"><label>Tanggal</label><input type="date" name="date" value="${d.date}" min="${cfg.today}" readonly></div>
        <div class="field"><label>Mulai</label><select name="start">${hoursOpts(startMin, d.branch.close_hour - 1, s0)}</select></div>
        <div class="field"><label>Durasi</label><select name="dur">${[1, 2, 3, 4].map((n) => opt(n, `${n} jam`, 1)).join('')}</select></div>
        <div class="field"><label>Nama pelanggan</label><input name="name" required maxlength="80" autocomplete="off"></div>
        <div class="field"><label>No. HP / WhatsApp <span class="muted">(opsional)</span></label><input name="phone" inputmode="tel" autocomplete="off" placeholder="08…"></div>
        <div class="field"><label>Pelatih <span class="muted">(opsional)</span></label><select name="coach">${opt('', 'Tanpa pelatih')}${d.coaches.map((c) => opt(c.id, c.name)).join('')}</select></div>
        <div class="field"><label>Pembayaran</label><select name="pay">${Object.entries(meta.walkin_methods).map(([k, v]) => opt(k, `Bayar sekarang — ${v}`, 'cash')).join('')}${opt('later', 'Belum bayar (tagih nanti, hangus ' + cfg.hold_minutes + ' menit)')}</select></div>
        <div class="field span2"><label>Catatan</label><input name="notes" maxlength="200" autocomplete="off"></div>
        <div class="span2 wk-sum" id="wk-sum"></div>
        <div id="wk-err" class="span2"></div>
        <div class="span2 acts"><button class="btn btn-primary">Simpan walk-in</button></div>
      </form>`);
    const f = body.querySelector('#wf');
    const est = () => {
      const c = d.courts.find((x) => x.id === Number(f.court.value));
      const s = Number(f.start.value); const e = Math.min(s + Number(f.dur.value), d.branch.close_hour);
      let tot = 0; for (let h = s; h < e; h++) tot += d.peak.includes(h) ? c.peak_price_per_hour : c.price_per_hour;
      $('wk-sum').innerHTML = `${esc(c.name)} · ${hh(s)}–${hh(e)} · sewa lapangan <b>${rupiah(tot)}</b>${f.coach.value ? ' + tarif pelatih' : ''}`;
    };
    f.addEventListener('change', est); est();
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const s = Number(f.start.value); const en = Math.min(s + Number(f.dur.value), d.branch.close_hour);
      const btn = f.querySelector('button'); btn.disabled = true; $('wk-err').innerHTML = '';
      try {
        const o = await call('/admin/walkin', {
          branch: d.branch.slug, customer_name: f.name.value, customer_phone: f.phone.value, notes: f.notes.value,
          pay_now: f.pay.value !== 'later', payment_method: f.pay.value === 'later' ? undefined : f.pay.value,
          items: [{ court_id: Number(f.court.value), coach_id: f.coach.value ? Number(f.coach.value) : undefined, date: d.date, start_hour: s, end_hour: en }],
        });
        openDialog('Walk-in tersimpan', `<div class="alert ${o.status === 'paid' ? 'alert-ok' : 'alert-warn'}"><b>${esc(o.code)}</b> · ${rupiah(o.total_amount)} · ${o.status === 'paid' ? 'Lunas' : 'Belum bayar'}</div>
          <ul class="plain">${o.bookings.map((b) => `<li><b>${esc(b.code)}</b> — ${esc(b.court_name || '')} ${hh(b.start_hour)}–${hh(b.end_hour)} ${b.ticket_url ? `· <a href="${b.ticket_url}" target="_blank">e-tiket</a>` : ''}</li>`).join('')}</ul>
          <p class="small muted">${o.customer_phone && o.customer_phone !== '-' ? 'E-tiket juga dikirim ke WhatsApp pelanggan.' : 'Tanpa nomor HP: tidak ada notifikasi WhatsApp.'}</p>`);
        VIEWS.kalender();
      } catch (err) { $('wk-err').innerHTML = SP.errorHtml(err); btn.disabled = false; }
    });
  }

  // ============================================================== BOOKING
  VIEWS.booking = async () => {
    controls({ branch: 'all', date: true }, () => loadBookings());
    $('view').innerHTML = `<div class="toolbar">
        <div class="field"><label>Status</label><select id="f-status">${opt('', 'Semua')}${Object.entries(SP.STATUS).map(([k, v]) => opt(k, v[0])).join('')}</select></div>
        <div class="field"><label>Tanggal main</label><select id="f-date">${opt('day', 'Sesuai tanggal di atas')}${opt('', 'Semua tanggal')}</select></div>
        <div class="field grow"><label>Cari</label><input id="f-q" placeholder="Kode booking / pesanan / nama / no. HP"></div></div>
      <div class="table-wrap" id="bookings"></div>`;
    $('f-q').addEventListener('input', debounce(loadBookings));
    ['f-status', 'f-date'].forEach((id) => $(id).addEventListener('change', loadBookings));
    $('bookings').addEventListener('click', async (e) => {
      const ci = e.target.closest('button[data-ci]');
      if (ci) { ci.disabled = true; try { await call(`/admin/tickets/${ci.dataset.ci}/checkin`, {}); SP.toast('Check-in ✓'); loadBookings(); } catch (err) { SP.toast(err.message); ci.disabled = false; } return; }
      const tx = e.target.closest('[data-tx]'); if (tx) { txDialog('order', tx.dataset.tx, loadBookings); return; }
      const btn = e.target.closest('button[data-s]'); if (!btn) return;
      const labels = { paid: 'menandai LUNAS (bayar di kasir) — seluruh pesanan ikut lunas', completed: 'menandai SELESAI', cancelled: 'MEMBATALKAN' };
      if (!confirm(`Yakin ${labels[btn.dataset.s]} booking ini?`)) return;
      btn.disabled = true;
      try { await call(`/admin/bookings/${btn.dataset.id}/status`, { status: btn.dataset.s }); SP.toast('Status booking diperbarui'); loadBookings(); } catch (err) { SP.toast(err.message); btn.disabled = false; }
    });
    return loadBookings();
  };
  async function loadBookings() {
    const el = $('bookings'); if (!el) return;
    el.innerHTML = SP.loadingHtml();
    try {
      const rows = await call('/admin/bookings?' + params({ branch: fixedBranch() || st.branch, status: $('f-status').value, date: $('f-date').value === 'day' ? st.date : '', q: $('f-q').value.trim() }));
      if (!rows.length) { el.innerHTML = '<div class="empty">Belum ada booking untuk filter ini.</div>'; return; }
      const edit = can('bookings.edit');
      el.innerHTML = `<table class="data"><thead><tr><th>Kode</th><th>Jadwal</th><th>Cabang / lapangan</th><th>Pelatih & alat</th><th>Pemesan</th><th class="num">Total</th><th>Status</th><th>Aksi</th></tr></thead><tbody>
        ${rows.map((b) => `<tr>
          <td><b>${esc(b.code)}</b>${b.order_code ? `<div class="small"><a href="#" data-tx="${esc(b.order_code)}">${esc(b.order_code)}</a></div>` : ''}<div class="small muted">${fmtDateTime(b.created_at)}</div></td>
          <td>${fmtDate(b.date, false)}<div class="small muted">${hh(b.start_hour)}–${hh(b.end_hour)}</div>${b.reschedule_count ? `<span class="tag">reschedule ${b.reschedule_count}×</span>` : ''}</td>
          <td>${esc(b.branch_name)}<div class="small muted">${b.court_name ? esc(b.court_name) : 'Tanpa lapangan'}</div></td>
          <td class="small">${b.coach_name ? esc(b.coach_name) + '<br>' : ''}${b.equipment_summary ? esc(b.equipment_summary) : ''}${!b.coach_name && !b.equipment_summary ? '<span class="muted">—</span>' : ''}</td>
          <td>${esc(b.customer_name)}<div class="small muted">${esc(b.customer_phone)} · ${b.players} org</div>${b.notes ? `<div class="small">${esc(b.notes)}</div>` : ''}</td>
          <td class="num">${rupiah(b.total_amount)}<div class="small muted">${methodLabel(b.payment_method)}</div></td>
          <td>${statusTag(b.status)}${b.checked_in_at ? `<div class="small">✓ check-in ${fmtDateTime(b.checked_in_at)}</div>` : ''}</td>
          <td class="nowrap">${edit && b.status === 'pending' ? `<button class="btn btn-primary btn-sm" data-id="${b.id}" data-s="paid">Tandai lunas</button>` : ''}
            ${can('checkin') && b.status === 'paid' && !b.checked_in_at && b.date === cfg.today ? `<button class="btn btn-primary btn-sm" data-ci="${esc(b.code)}">Check-in</button>` : ''}
            ${edit && b.status === 'paid' ? `<button class="btn btn-outline btn-sm" data-id="${b.id}" data-s="completed">Selesai</button>` : ''}
            ${edit && ['pending', 'paid'].includes(b.status) ? `<button class="btn btn-danger btn-sm" data-id="${b.id}" data-s="cancelled">Batal</button>` : ''}</td></tr>`).join('')}
        </tbody></table>`;
    } catch (err) { el.innerHTML = SP.errorHtml(err); }
  }

  // ============================================================== TRANSAKSI & REFUND
  const TX_TYPE = { order: 'Booking', booking: 'Booking (lama)', fnb: 'Restoran' };
  VIEWS.transaksi = async () => {
    controls({ branch: 'all', period: true }, () => loadTx());
    $('view').innerHTML = `<div class="toolbar">
        <div class="field"><label>Jenis</label><select id="t-type">${opt('', 'Semua')}${opt('order', 'Booking lapangan')}${opt('fnb', 'Restoran')}</select></div>
        <div class="field"><label>Status</label><select id="t-status">${opt('', 'Semua')}${opt('pending', 'Menunggu pembayaran')}${opt('paid', 'Lunas')}${opt('cancelled', 'Dibatalkan')}${opt('expired', 'Kedaluwarsa')}${opt('refund', 'Perlu refund')}</select></div>
        <div class="field"><label>Sumber</label><select id="t-source">${opt('', 'Semua')}${opt('online', 'Online')}${opt('walkin', 'Walk-in kasir')}</select></div>
        <div class="field grow"><label>Cari</label><input id="t-q" placeholder="Kode OR/SP/FB, nama, no. HP"></div></div>
      <div class="kpi" id="t-kpi"></div><div class="table-wrap" id="t-list"></div>`;
    $('t-q').addEventListener('input', debounce(loadTx));
    ['t-type', 't-status', 't-source'].forEach((id) => $(id).addEventListener('change', loadTx));
    $('t-list').addEventListener('click', (e) => { const b = e.target.closest('[data-tx]'); if (b) txDialog(b.dataset.type, b.dataset.tx, loadTx); });
    return loadTx();
  };
  async function loadTx() {
    const el = $('t-list'); if (!el) return;
    el.innerHTML = SP.loadingHtml();
    try {
      const r = await call('/admin/transactions?' + params({ branch: fixedBranch() || st.branch, from: st.from, to: st.to, type: $('t-type').value, status: $('t-status').value, source: $('t-source').value, q: $('t-q').value.trim() }));
      $('t-kpi').innerHTML = `<div class="card"><span>Transaksi</span><b>${r.totals.count}</b></div>
        <div class="card"><span>Lunas</span><b>${rupiah(r.totals.paid)}</b></div>
        <div class="card"><span>Menunggu pembayaran</span><b class="warn">${rupiah(r.totals.pending)}</b></div>
        <div class="card"><span>Perlu refund</span><b class="${r.totals.refund_due ? 'danger' : ''}">${rupiah(r.totals.refund_due)}</b><span class="small">sudah direfund ${rupiah(r.totals.refunded)}</span></div>`;
      const badge = $('badge-transaksi'); if (badge) badge.textContent = r.totals.refund_due ? '!' : '';
      if (!r.rows.length) { el.innerHTML = '<div class="empty">Tidak ada transaksi untuk filter ini.</div>'; return; }
      const more = r.totals.count > r.rows.length ? `<p class="small muted" style="margin:0;padding:.75rem 1rem">Menampilkan ${r.rows.length} transaksi terbaru dari ${r.totals.count}. Persempit tanggal atau gunakan pencarian untuk melihat yang lain.</p>` : '';
      el.innerHTML = `${more}<table class="data"><thead><tr><th>Kode</th><th>Jenis</th><th>Waktu</th><th>Pelanggan</th><th>Cabang</th><th class="num">Nominal</th><th>Metode</th><th>Status</th><th></th></tr></thead><tbody>
        ${r.rows.map((t) => `<tr>
          <td><b>${esc(t.code)}</b>${t.items > 1 ? `<div class="small muted">${t.items} slot</div>` : ''}</td>
          <td class="small">${TX_TYPE[t.type]}<div class="muted">${t.source === 'walkin' ? 'walk-in' : t.type === 'fnb' ? esc(SP.SERVICE_LABEL[t.source] || t.source || '') : 'online'}</div></td>
          <td class="small">${fmtDateTime(t.created_at)}</td>
          <td>${esc(t.customer_name)}<div class="small muted">${esc(t.customer_phone)}</div></td>
          <td class="small">${esc(t.branch_names || '')}</td>
          <td class="num">${rupiah(t.amount)}${t.refunded ? `<div class="small muted">refund ${rupiah(t.refunded)}</div>` : ''}</td>
          <td class="small">${methodLabel(t.method)}</td>
          <td>${statusTag(t.status)}${t.refund_due ? `<div><span class="tag red">Perlu refund ${rupiah(t.refund_due)}</span></div>` : ''}</td>
          <td><button class="btn btn-outline btn-sm" data-tx="${esc(t.code)}" data-type="${t.type}">Detail</button></td></tr>`).join('')}
        </tbody></table>`;
    } catch (err) { el.innerHTML = SP.errorHtml(err); }
  }

  async function txDialog(type, code, after) {
    const body = openDialog(code, SP.loadingHtml(), true);
    let t;
    try { t = await call(`/admin/transactions/${type}/${encodeURIComponent(code)}`); } catch (err) { body.innerHTML = SP.errorHtml(err); return; }
    const o = t.order;
    const status = type === 'fnb' ? (o.status === 'cancelled' ? 'cancelled' : o.payment_status === 'paid' ? 'paid' : 'pending') : o ? o.status : t.bookings[0].status;
    const amount = type === 'fnb' ? o.total : o ? o.total_amount : t.bookings[0].total_amount;
    const refunded = t.refunds.reduce((s, r) => s + r.amount, 0);
    const paidDeposit = t.payments.filter((p) => p.status === 'paid').reduce((s, p) => s + p.amount, 0);
    let due = 0;
    if (type === 'fnb') due = o.status === 'cancelled' && o.payment_status === 'paid' ? o.total - refunded : 0;
    else if (o && ['expired', 'cancelled'].includes(o.status)) due = paidDeposit - refunded;
    else due = t.bookings.filter((b) => b.status === 'cancelled' && b.paid_at).reduce((s, b) => s + b.total_amount, 0) - refunded;
    due = Math.max(0, due);
    const canPay = can('bookings.edit') && status === 'pending' && type !== 'booking';
    const canCancel = can('bookings.edit') && type !== 'booking' && (type === 'fnb' ? !['cancelled', 'served'].includes(o.status) : ['pending', 'paid'].includes(status));
    body.innerHTML = `
      <div class="tx-head"><div>${statusTag(status)} <span class="small muted">${TX_TYPE[type]}${o && o.source === 'walkin' ? ' · walk-in' : ''}</span></div><b class="big">${rupiah(amount)}</b></div>
      <dl class="kv">
        <dt>Pelanggan</dt><dd>${esc((o || t.bookings[0]).customer_name || o?.customer_name || '')} ${o?.customer_phone ? `· ${esc(o.customer_phone)}` : ''}</dd>
        <dt>Dibuat</dt><dd>${fmtDateTime((o || {}).created_at || t.bookings[0]?.created_at)}</dd>
        ${o?.paid_at ? `<dt>Dibayar</dt><dd>${fmtDateTime(o.paid_at)} · ${methodLabel(o.payment_method)}</dd>` : ''}
        ${o?.note ? `<dt>Catatan</dt><dd>${esc(o.note)}</dd>` : ''}
      </dl>
      ${t.bookings ? `<h4>Isi pesanan</h4><div class="table-wrap"><table class="data"><tbody>${t.bookings.map((b) => `<tr><td><b>${esc(b.code)}</b></td><td class="small">${esc(b.branch_name)} · ${esc(b.court_name || b.coach_name || '')}<br>${fmtDate(b.date, false)} ${hh(b.start_hour)}–${hh(b.end_hour)}</td><td class="num">${rupiah(b.total_amount)}</td><td>${statusTag(b.status)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${t.items ? `<h4>Item</h4><ul class="plain">${t.items.map((i) => `<li>${esc(i.name)} ×${i.qty} — ${rupiah(i.subtotal)}</li>`).join('')}</ul>` : ''}
      ${t.payments.length ? `<h4>Pembayaran</h4><ul class="plain small">${t.payments.map((p) => `<li>${fmtDateTime(p.created_at)} · ${esc(p.provider)} ${methodLabel(p.method)} · ${rupiah(p.amount)} · <b>${esc(p.status)}</b></li>`).join('')}</ul>` : ''}
      ${t.refunds.length ? `<h4>Refund</h4><ul class="plain small">${t.refunds.map((r) => `<li>${fmtDateTime(r.created_at)} · ${esc(r.ref_code)} · ${rupiah(r.amount)} via ${esc(meta.refund_methods[r.method] || r.method)}${r.note ? ` — ${esc(r.note)}` : ''}</li>`).join('')}</ul>` : ''}
      ${t.events && t.events.length ? `<details><summary class="small">Riwayat (${t.events.length})</summary><ul class="plain small">${t.events.map((e) => `<li>${fmtDateTime(e.created_at)} · ${esc(e.code)} · ${esc(e.action)} ${e.detail ? '— ' + esc(e.detail) : ''}</li>`).join('')}</ul></details>` : ''}
      <div id="tx-err"></div>
      ${canPay ? `<form class="tx-act" id="tx-pay"><b>Terima pembayaran di kasir</b><select name="m">${Object.entries(meta.walkin_methods).map(([k, v]) => opt(k, v)).join('')}</select><button class="btn btn-primary btn-sm">Tandai lunas</button></form>` : ''}
      ${due > 0 && can('transactions.refund') ? `<form class="tx-act" id="tx-refund"><b>Refund — sisa ${rupiah(due)}</b><input name="amount" type="number" min="1" max="${due}" value="${due}"><select name="m">${Object.entries(meta.refund_methods).map(([k, v]) => opt(k, v, 'transfer')).join('')}</select><input name="note" placeholder="Catatan (no. rekening, alasan)"><button class="btn btn-primary btn-sm">Catat refund</button></form>` : ''}
      ${due > 0 && !can('transactions.refund') ? `<div class="alert alert-warn small">Perlu refund ${rupiah(due)}. Refund dicatat oleh finance/manajer.</div>` : ''}
      ${canCancel ? `<form class="tx-act" id="tx-cancel"><b>Batalkan</b><input name="reason" required placeholder="Alasan pembatalan"><button class="btn btn-danger btn-sm">Batalkan transaksi</button></form>
        ${status === 'paid' ? '<p class="small muted">Pesanan lunas yang dibatalkan masuk daftar "Perlu refund".</p>' : ''}` : ''}`;
    const done = (msg) => { SP.toast(msg); txDialog(type, code, after); if (after) after(); };
    body.querySelector('#tx-pay')?.addEventListener('submit', async (e) => {
      e.preventDefault(); e.target.querySelector('button').disabled = true;
      try { await call(`/admin/transactions/${type}/${code}/pay`, { method: e.target.m.value }); done('Pembayaran dicatat'); } catch (err) { $('tx-err').innerHTML = SP.errorHtml(err); e.target.querySelector('button').disabled = false; }
    });
    body.querySelector('#tx-cancel')?.addEventListener('submit', async (e) => {
      e.preventDefault(); if (!confirm('Batalkan transaksi ini?')) return;
      try { await call(`/admin/transactions/${type}/${code}/cancel`, { reason: e.target.reason.value }); done('Transaksi dibatalkan'); } catch (err) { $('tx-err').innerHTML = SP.errorHtml(err); }
    });
    body.querySelector('#tx-refund')?.addEventListener('submit', async (e) => {
      e.preventDefault(); e.target.querySelector('button').disabled = true;
      try { await call('/admin/refunds', { type, code, amount: Number(e.target.amount.value), method: e.target.m.value, note: e.target.note.value }); done('Refund dicatat'); } catch (err) { $('tx-err').innerHTML = SP.errorHtml(err); e.target.querySelector('button').disabled = false; }
    });
  }

  // ============================================================== CHECK-IN
  const TSTATE = { valid: ['Berlaku', 'green'], checked_in: ['Sudah check-in', 'blue'], used: ['Sudah dipakai', 'gray'], unpaid: ['Belum dibayar', 'amber'], invalid: ['Tidak berlaku', 'red'] };
  VIEWS.checkin = async () => {
    $('view').innerHTML = `<form class="toolbar" id="ci-form"><div class="field grow"><label for="ci-code">Kode booking (SP…) — ketik atau tempel hasil pindai QR</label><input id="ci-code" placeholder="SP…" autocomplete="off" class="upper"></div><button class="btn btn-primary">Cari tiket</button></form>
      <p class="small muted">QR di e-tiket berisi tautan tiket. Memindai QR dengan kamera HP yang sudah login langsung membuka tiket beserta tombol check-in.</p><div id="ci-result"></div>`;
    $('ci-form').addEventListener('submit', (e) => {
      e.preventDefault();
      let v = $('ci-code').value.trim(); const m = v.match(/code=([A-Z0-9]+)/i); if (m) v = m[1];
      if (v) findTicket(v.toUpperCase());
    });
    $('ci-result').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-ci]'); if (!b) return;
      b.disabled = true;
      try { await call(`/admin/tickets/${encodeURIComponent(b.dataset.ci)}/checkin`, {}); SP.toast(`${b.dataset.ci} check-in ✓`); findTicket(b.dataset.ci); } catch (err) { SP.toast(err.message); b.disabled = false; }
    });
    const q = SP.qs('ci'); if (q) { $('ci-code').value = q; findTicket(q.toUpperCase()); history.replaceState(null, '', '/admin#checkin'); } else $('ci-code').focus();
  };
  async function findTicket(code) {
    const el = $('ci-result'); el.innerHTML = SP.loadingHtml();
    try {
      const t = await call('/admin/tickets/' + encodeURIComponent(code));
      const [label, tone] = TSTATE[t.state] || TSTATE.invalid;
      const today = t.date === cfg.today;
      el.innerHTML = `<div class="card narrow"><div class="row-between"><h3 style="margin:0">${esc(t.code)}</h3><span class="tag ${tone}">${label}</span></div>
        <dl class="kv" style="margin-top:1rem"><dt>Pemesan</dt><dd>${esc(t.customer_name)} · ${esc(t.customer_phone_masked)} · ${t.players} org</dd>
        <dt>Jadwal</dt><dd>${fmtDate(t.date)} · ${hh(t.start_hour)}–${hh(t.end_hour)}${today ? '' : ' <span class="tag amber">bukan hari ini</span>'}</dd>
        <dt>Tempat</dt><dd>${esc(t.court_name || 'Tanpa lapangan')} · ${esc(t.branch_name)}</dd>
        ${t.coach_name ? `<dt>Pelatih</dt><dd>${esc(t.coach_name)}</dd>` : ''}
        ${t.equipment.length ? `<dt>Alat</dt><dd>${t.equipment.map((e) => `${esc(e.name)} ×${e.qty}`).join(', ')}</dd>` : ''}
        ${t.checked_in_at ? `<dt>Check-in</dt><dd>${fmtDateTime(t.checked_in_at)}</dd>` : ''}</dl>
        ${t.state === 'valid' ? `<button class="btn btn-primary" data-ci="${esc(t.code)}" ${today ? '' : 'disabled'}>Check-in</button>` : ''}</div>`;
    } catch (err) { el.innerHTML = SP.errorHtml(err); }
  }

  // ============================================================== RESTORAN
  const NEXT = { received: [['preparing', 'Mulai siapkan']], preparing: [['ready', 'Siap disajikan']], ready: [['served', 'Sudah disajikan']] };
  const whereLabel = (o) => (o.service_type === 'court' ? `Antar ke ${esc(o.court_name || 'lapangan')}${o.booking_code ? ` <span class="muted">(${esc(o.booking_code)})</span>` : ''}`
    : o.service_type === 'dine_in' ? `Dine-in${o.table_no ? ' · meja ' + esc(o.table_no) : ''}` : 'Bawa pulang');
  const whenLabel = (o) => (o.serve_hour != null ? `antar ${hh(o.serve_hour)}` : `pesan ${SP.parseUtc(o.created_at).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })}`);
  const orderActions = (o) => `${(NEXT[o.status] || []).map(([s, l]) => `<button class="btn btn-primary btn-sm" data-oid="${o.id}" data-os="${s}">${l}</button>`).join('')}
    ${o.payment_status === 'unpaid' && o.status !== 'cancelled' ? `<button class="btn btn-outline btn-sm" data-oid="${o.id}" data-os="paid">Tandai lunas</button>` : ''}
    ${['received', 'preparing'].includes(o.status) ? `<button class="btn btn-danger btn-sm" data-oid="${o.id}" data-os="cancelled">Batal</button>` : ''}`;
  let fnbTimer;
  VIEWS.restoran = async () => {
    controls({ branch: 'all', date: true }, () => loadOrders());
    $('view').innerHTML = `<div class="toolbar"><div class="field"><label>Tampilan</label><select id="o-view">${opt('board', 'Papan dapur (aktif)')}${opt('list', 'Semua pesanan')}${opt('unpaid', 'Belum dibayar')}</select></div>
      <div class="field grow"><label>Cari</label><input id="o-q" placeholder="Kode pesanan / booking / nama / no. HP"></div></div>
      <p class="small muted">Papan dapur diperbarui otomatis tiap 30 detik.</p><div id="orders"></div>`;
    $('o-q').addEventListener('input', debounce(loadOrders));
    $('o-view').addEventListener('change', loadOrders);
    $('orders').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-os]'); if (!btn) return;
      const s = btn.dataset.os;
      if (s === 'cancelled' && !confirm('Batalkan pesanan ini?')) return;
      if (s === 'paid' && !confirm('Tandai pesanan ini LUNAS (dibayar di kasir)?')) return;
      btn.disabled = true;
      try { await call(`/admin/fnb/orders/${btn.dataset.oid}/status`, { status: s }); SP.toast(s === 'paid' ? 'Pembayaran dicatat' : `Status: ${SP.FNB_STATUS[s][0]}`); loadOrders(); } catch (err) { SP.toast(err.message); btn.disabled = false; }
    });
    clearInterval(fnbTimer);
    fnbTimer = setInterval(() => { if (st.view === 'restoran' && $('o-view')?.value === 'board' && !document.hidden) loadOrders(true); }, 30000);
    return loadOrders();
  };
  async function loadOrders(quiet) {
    const el = $('orders'); if (!el) return;
    const view = $('o-view').value;
    if (!quiet) el.innerHTML = SP.loadingHtml();
    try {
      const rows = await call('/admin/fnb/orders?' + params({ branch: fixedBranch() || st.branch, date: st.date, q: $('o-q').value.trim(), status: view === 'board' ? 'active' : view === 'unpaid' ? 'unpaid' : '' }));
      if (view === 'board') {
        el.innerHTML = `<div class="board">${[['received', 'Pesanan masuk'], ['preparing', 'Sedang disiapkan'], ['ready', 'Siap disajikan']].map(([s, label]) => {
          const list = rows.filter((o) => o.status === s);
          return `<div class="col"><h4>${label} <span class="tag">${list.length}</span></h4>${list.map((o) => `<div class="ticket">
            <div class="top"><b>${esc(o.code)}</b><span class="small muted">${whenLabel(o)}</span></div>
            <div class="small">${whereLabel(o)} · ${esc(o.branch_name)}</div>
            <ul>${(o.items_summary || '').split(', ').map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
            ${o.notes ? `<div class="small">Catatan: ${esc(o.notes)}</div>` : ''}
            <div class="small muted">${esc(o.customer_name)} · ${rupiah(o.total)} ${SP.payTag(o.payment_status)}</div>
            <div class="acts">${orderActions(o)}</div></div>`).join('') || '<div class="small muted" style="padding:.25rem">Kosong</div>'}</div>`;
        }).join('')}</div>`;
        return;
      }
      if (!rows.length) { el.innerHTML = '<div class="empty">Belum ada pesanan untuk filter ini.</div>'; return; }
      el.innerHTML = `<div class="table-wrap"><table class="data"><thead><tr><th>Kode</th><th>Penyajian</th><th>Pesanan</th><th>Pemesan</th><th class="num">Total</th><th>Status</th><th>Aksi</th></tr></thead><tbody>
        ${rows.map((o) => `<tr><td><b>${esc(o.code)}</b><div class="small muted">${fmtDateTime(o.created_at)}</div></td>
          <td class="small">${whereLabel(o)}<div class="muted">${esc(o.branch_name)} · ${whenLabel(o)}</div></td>
          <td class="small">${esc(o.items_summary || '')}</td><td>${esc(o.customer_name)}<div class="small muted">${esc(o.customer_phone)}</div></td>
          <td class="num">${rupiah(o.total)}<div class="small muted">${methodLabel(o.payment_method)}</div></td>
          <td>${SP.fnbStatusTag(o.status)}<div>${SP.payTag(o.payment_status)}</div></td><td class="nowrap">${orderActions(o)}</td></tr>`).join('')}
        </tbody></table></div>`;
    } catch (err) { el.innerHTML = SP.errorHtml(err); }
  }

  // ============================================================== STOK MENU
  VIEWS.menu = async () => {
    controls({ branch: 'one' }, () => VIEWS.menu());
    const m = await call('/admin/fnb/menu?branch=' + encodeURIComponent(oneBranch()));
    $('view').innerHTML = `<p class="small muted">${esc(m.restaurant.name)} · buka ${hh(m.restaurant.open_hour)}–${hh(m.restaurant.close_hour)}. Matikan sakelar bila menu habis; pelanggan tidak bisa memesannya sampai dinyalakan lagi.</p>
      <div class="table-wrap"><table class="data"><thead><tr><th>Menu</th><th>Kategori</th><th class="num">Harga</th><th>Tersedia</th></tr></thead><tbody>
      ${m.items.map((i) => `<tr><td>${SP.dishIcon(i)} <b>${esc(i.name)}</b></td><td>${esc(i.category)}</td><td class="num">${rupiah(i.price)}</td>
        <td><label class="switch"><input type="checkbox" data-mid="${i.id}" ${i.is_available ? 'checked' : ''}><span></span></label> <span class="small ${i.is_available ? '' : 'muted'}">${i.is_available ? 'Tersedia' : 'Habis'}</span></td></tr>`).join('')}
      </tbody></table></div>`;
    $('view').addEventListener('change', async (e) => {
      const cb = e.target.closest('input[data-mid]'); if (!cb) return;
      cb.disabled = true;
      try { const r = await call(`/admin/fnb/menu/${cb.dataset.mid}`, { is_available: cb.checked }); SP.toast(`${r.name}: ${r.is_available ? 'tersedia' : 'habis'}`); VIEWS.menu(); } catch (err) { SP.toast(err.message); cb.checked = !cb.checked; cb.disabled = false; }
    });
  };

  // ============================================================== WHATSAPP
  const WA_STATUS = { logged: ['Tercatat (mode demo)', 'gray'], sent: ['Terkirim', 'green'], queued: ['Antre', 'amber'], failed: ['Gagal', 'red'] };
  VIEWS.wa = async () => {
    $('view').innerHTML = `<div class="toolbar"><div class="field grow"><label for="wa-ref">Filter kode (OR/SP/FB)</label><input id="wa-ref" class="upper" placeholder="Kosongkan untuk semua"></div></div>
      <p class="small muted">${cfg.wa_provider === 'log' ? 'Mode demo: pesan WhatsApp dicatat di sini dan belum dikirim otomatis. Isi FONNTE_TOKEN dan WA_PROVIDER=fonnte di server untuk kirim otomatis. Tombol "Kirim manual" membuka WhatsApp dengan pesan siap kirim.' : 'Pesan dikirim otomatis lewat gateway WhatsApp; pesan gagal dicoba ulang hingga 3 kali.'}</p>
      <div class="table-wrap" id="wa-list"></div>`;
    const load = async () => {
      const el = $('wa-list'); el.innerHTML = SP.loadingHtml();
      try {
        const rows = await call('/admin/notifications?' + params({ limit: 150, ref: $('wa-ref').value.trim().toUpperCase() }));
        if (!rows.length) { el.innerHTML = '<div class="empty">Belum ada notifikasi.</div>'; return; }
        el.innerHTML = `<table class="data"><thead><tr><th>Waktu</th><th>Kejadian</th><th>Tujuan</th><th>Isi pesan</th><th>Status</th><th></th></tr></thead><tbody>
          ${rows.map((n) => { const [l, tone] = WA_STATUS[n.status] || [n.status, 'gray']; return `<tr><td class="small">${fmtDateTime(n.created_at)}</td>
            <td class="small"><b>${esc(n.event)}</b><div class="muted">${esc(n.ref_code || '')}</div></td><td class="small">${esc(n.to_phone)}</td>
            <td class="small"><div class="wa-body">${esc(n.body)}</div></td><td><span class="tag ${tone}">${l}</span>${n.error ? `<div class="small muted">${esc(n.error)}</div>` : ''}</td>
            <td><a class="btn btn-outline btn-sm" target="_blank" rel="noopener" href="https://wa.me/${String(n.to_phone).replace(/\D/g, '').replace(/^0/, '62')}?text=${encodeURIComponent(n.body)}">Kirim manual</a></td></tr>`; }).join('')}
          </tbody></table>`;
      } catch (err) { el.innerHTML = SP.errorHtml(err); }
    };
    $('wa-ref').addEventListener('input', debounce(load));
    return load();
  };

  // ============================================================== MASTER LAPANGAN & TARIF
  VIEWS.master = async () => {
    controls({ branch: 'one' }, () => VIEWS.master());
    const m = await call('/admin/master?branch=' + encodeURIComponent(oneBranch()));
    const b = m.branch;
    $('view').innerHTML = `
      <section class="card">
        <h3>Jam operasional & aturan tarif — ${esc(b.name)}</h3>
        <form id="tf" class="form-grid four">
          <div class="field"><label>Jam buka</label><select name="open">${hoursOpts(0, 23, b.open_hour)}</select></div>
          <div class="field"><label>Jam tutup</label><select name="close">${hoursOpts(1, 24, b.close_hour)}</select></div>
          <div class="field"><label>Tarif peak mulai</label><select name="peak">${hoursOpts(0, 24, b.peak_start_hour)}</select></div>
          <div class="field"><label>Sabtu & Minggu</label><select name="wk">${opt(1, 'Tarif peak seharian', b.weekend_peak ? 1 : 0)}${opt(0, 'Sama seperti hari kerja', b.weekend_peak ? 1 : 0)}</select></div>
          <div class="span4 row-between"><p class="small muted">Hari kerja: tarif normal sebelum ${hh(b.peak_start_hour)}, tarif peak setelahnya. Hari libur di menu "Hari libur & tutup" otomatis memakai tarif peak seharian.</p><button class="btn btn-primary btn-sm">Simpan aturan</button></div>
        </form>
        <div id="tf-err"></div>
      </section>
      <div class="row-between mt"><h3>Lapangan & tarif per jam</h3><button class="btn btn-primary btn-sm" id="add-court">+ Tambah lapangan</button></div>
      <div class="table-wrap"><table class="data"><thead><tr><th>Lapangan</th><th>Tipe</th><th class="num">Tarif normal</th><th class="num">Tarif peak</th><th class="num">Booking mendatang</th><th>Status</th><th></th></tr></thead><tbody>
        ${m.courts.map((c) => `<tr class="${c.is_active ? '' : 'dim'}"><td><b>${esc(c.name)}</b><div class="small muted">${esc(c.surface || '')}</div></td><td>${c.type === 'indoor' ? 'Indoor' : 'Outdoor'}</td>
          <td class="num">${rupiah(c.price_per_hour)}</td><td class="num">${rupiah(c.peak_price_per_hour)}</td><td class="num">${c.upcoming}</td>
          <td>${c.is_active ? '<span class="tag green">Aktif</span>' : '<span class="tag gray">Nonaktif</span>'}</td>
          <td><button class="btn btn-outline btn-sm" data-court="${c.id}">Ubah</button></td></tr>`).join('')}
      </tbody></table></div>
      <div class="bo-grid2 mt">
        <section><h3>Tarif pelatih</h3><div class="table-wrap"><table class="data"><thead><tr><th>Pelatih</th><th class="num">Tarif / jam</th><th>Aktif</th><th></th></tr></thead><tbody>
          ${m.coaches.map((c) => `<tr data-coach="${c.id}"><td><b>${esc(c.name)}</b><div class="small muted">${esc(c.level)}</div></td>
            <td class="num"><input type="number" class="in-num" name="price" min="10000" step="5000" value="${c.price_per_hour}"></td>
            <td><label class="switch"><input type="checkbox" name="active" ${c.is_active ? 'checked' : ''}><span></span></label></td>
            <td><button class="btn btn-outline btn-sm" data-save-coach="${c.id}">Simpan</button></td></tr>`).join('')}</tbody></table></div></section>
        <section><h3>Tarif & stok peralatan</h3><div class="table-wrap"><table class="data"><thead><tr><th>Peralatan</th><th class="num">Tarif / sesi</th><th class="num">Stok</th><th></th></tr></thead><tbody>
          ${m.equipment.map((e) => `<tr data-eq="${e.id}"><td><b>${esc(e.name)}</b><div class="small muted">${esc(e.category)}</div></td>
            <td class="num"><input type="number" class="in-num" name="price" min="0" step="5000" value="${e.price_per_session}"></td>
            <td class="num"><input type="number" class="in-num sm" name="stock" min="0" value="${e.stock}"></td>
            <td><button class="btn btn-outline btn-sm" data-save-eq="${e.id}">Simpan</button></td></tr>`).join('')}</tbody></table></div></section>
      </div>`;
    $('tf').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target;
      try {
        await call('/admin/master/branch/' + b.slug, { open_hour: Number(f.open.value), close_hour: Number(f.close.value), peak_start_hour: Number(f.peak.value), weekend_peak: f.wk.value === '1' });
        SP.toast('Aturan tarif disimpan'); VIEWS.master();
      } catch (err) { $('tf-err').innerHTML = SP.errorHtml(err); }
    });
    $('add-court').onclick = () => courtDialog(null, b);
    $('view').addEventListener('click', async (e) => {
      const ec = e.target.closest('[data-court]');
      if (ec) { courtDialog(m.courts.find((c) => c.id === Number(ec.dataset.court)), b); return; }
      const sc = e.target.closest('[data-save-coach]');
      if (sc) {
        const tr = sc.closest('tr');
        try { await call('/admin/master/coaches/' + sc.dataset.saveCoach, { price_per_hour: Number(tr.querySelector('[name=price]').value), is_active: tr.querySelector('[name=active]').checked }); SP.toast('Tarif pelatih disimpan'); } catch (err) { SP.toast(err.details?.[0] || err.message); }
      }
      const se = e.target.closest('[data-save-eq]');
      if (se) {
        const tr = se.closest('tr');
        try { await call('/admin/master/equipment/' + se.dataset.saveEq, { price_per_session: Number(tr.querySelector('[name=price]').value), stock: Number(tr.querySelector('[name=stock]').value) }); SP.toast('Peralatan disimpan'); } catch (err) { SP.toast(err.details?.[0] || err.message); }
      }
    });
  };
  function courtDialog(c, b) {
    const body = openDialog(c ? `Ubah ${c.name}` : `Tambah lapangan — ${b.name}`, `
      <form id="cf" class="form-grid">
        <div class="field span2"><label>Nama lapangan</label><input name="name" required maxlength="60" value="${esc(c?.name || '')}"></div>
        <div class="field"><label>Tipe</label><select name="type">${opt('indoor', 'Indoor', c?.type || 'indoor')}${opt('outdoor', 'Outdoor', c?.type)}</select></div>
        <div class="field"><label>Permukaan</label><input name="surface" maxlength="60" value="${esc(c?.surface || 'Artificial grass')}"></div>
        <div class="field"><label>Tarif normal / jam</label><input name="price" type="number" min="10000" step="5000" required value="${c?.price_per_hour || 250000}"></div>
        <div class="field"><label>Tarif peak / jam</label><input name="peak" type="number" min="10000" step="5000" required value="${c?.peak_price_per_hour || 350000}"></div>
        <div class="field span2"><label>Deskripsi</label><input name="desc" maxlength="300" value="${esc(c?.description || '')}"></div>
        ${c ? `<label class="span2 check"><input type="checkbox" name="active" ${c.is_active ? 'checked' : ''}> Lapangan aktif (bisa dibooking)</label>` : ''}
        <div id="cf-err" class="span2"></div>
        <div class="span2 acts"><button class="btn btn-primary">${c ? 'Simpan perubahan' : 'Tambah lapangan'}</button></div>
      </form>
      ${c ? '<p class="small muted">Perubahan tarif berlaku untuk booking baru. Booking yang sudah dibuat tetap memakai harga lama. Lapangan yang masih punya booking mendatang tidak bisa dinonaktifkan; untuk perbaikan sementara pakai "Blokir & maintenance".</p>' : ''}`);
    body.querySelector('#cf').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target;
      const data = { branch: b.slug, name: f.name.value, type: f.type.value, surface: f.surface.value, price_per_hour: Number(f.price.value), peak_price_per_hour: Number(f.peak.value), description: f.desc.value };
      if (c) data.is_active = f.active.checked;
      try { await call(c ? '/admin/master/courts/' + c.id : '/admin/master/courts', data); closeDialog(); SP.toast('Lapangan disimpan'); VIEWS.master(); } catch (err) { $('cf-err').innerHTML = SP.errorHtml(err); }
    });
  }

  // ============================================================== HARI LIBUR & TUTUP
  VIEWS.libur = async () => {
    controls({ branch: 'all' }, () => VIEWS.libur());
    const rows = await call('/admin/calendar/days?' + params({ branch: fixedBranch() || st.branch, from: SP.addDays(cfg.today, -30) }));
    $('view').innerHTML = `
      <section class="card"><h3>Tambah tanggal</h3>
        <form id="hf" class="form-grid four">
          <div class="field"><label>Tanggal</label><input type="date" name="date" required min="${cfg.today}"></div>
          <div class="field"><label>Jenis</label><select name="kind">${opt('holiday', 'Hari libur — tarif peak seharian')}${opt('closed', 'Cabang tutup — tidak bisa booking')}</select></div>
          <div class="field"><label>Berlaku untuk</label><select name="branch">${fixedBranch() ? opt(fixedBranch(), me.branch.name) : opt('', 'Semua cabang') + branches().map((b) => opt(b.slug, b.name, st.branch)).join('')}</select></div>
          <div class="field"><label>Keterangan</label><input name="note" required maxlength="120" placeholder="mis. Idul Fitri, Renovasi"></div>
          <div id="hf-err" class="span4"></div>
          <div class="span4 acts"><button class="btn btn-primary btn-sm">Simpan</button></div>
        </form></section>
      <h3 class="mt">Daftar tanggal</h3>
      ${rows.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Tanggal</th><th>Jenis</th><th>Cabang</th><th>Keterangan</th><th></th></tr></thead><tbody>
        ${rows.map((r) => `<tr class="${r.date < cfg.today ? 'dim' : ''}"><td><b>${fmtDate(r.date)}</b></td><td>${r.kind === 'closed' ? '<span class="tag red">Tutup</span>' : '<span class="tag amber">Libur (peak)</span>'}</td>
          <td>${r.branch_name ? esc(r.branch_name) : 'Semua cabang'}</td><td>${esc(r.note || '')}</td>
          <td>${!fixedBranch() || r.branch_id ? `<button class="btn btn-danger btn-sm" data-del="${r.id}">Hapus</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Belum ada hari libur atau tutup.</div>'}`;
    $('hf').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target;
      try {
        const r = await call('/admin/calendar/days', { date: f.date.value, kind: f.kind.value, branch: f.branch.value, note: f.note.value });
        if (r.affected_bookings && r.affected_bookings.length) {
          openDialog('Ada booking di tanggal tutup', `<div class="alert alert-warn">${r.affected_bookings.length} booking aktif jatuh di tanggal ini. Hubungi pelanggan untuk reschedule atau batalkan & refund.</div>
            <ul class="plain">${r.affected_bookings.map((b) => `<li><b>${esc(b.code)}</b> · ${esc(b.customer_name)} · ${esc(b.branch_name)} ${hh(b.start_hour)}–${hh(b.end_hour)}</li>`).join('')}</ul>`);
        } else SP.toast('Tanggal disimpan');
        VIEWS.libur();
      } catch (err) { $('hf-err').innerHTML = SP.errorHtml(err); }
    });
    $('view').querySelector('table')?.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-del]'); if (!b || !confirm('Hapus tanggal ini?')) return;
      try { await call('/admin/calendar/days/' + b.dataset.del, null, 'DELETE'); SP.toast('Dihapus'); VIEWS.libur(); } catch (err) { SP.toast(err.message); }
    });
  };

  // ============================================================== BLOKIR & MAINTENANCE
  VIEWS.blokir = async () => {
    controls({ branch: 'one' }, () => VIEWS.blokir());
    const slug = oneBranch();
    const rows = await call('/admin/blocks?' + params({ branch: slug, from: cfg.today }));
    $('view').innerHTML = `<div class="row-between"><p class="small muted">Slot yang diblokir tidak bisa dibooking online maupun walk-in, dan tampil di jadwal publik sebagai "Maint.". Blokir ditolak bila sudah ada booking di jam tersebut.</p>
      <button class="btn btn-primary btn-sm" id="add-block">+ Blokir jadwal</button></div>
      ${rows.length ? `<div class="table-wrap mt"><table class="data"><thead><tr><th>Tanggal</th><th>Jam</th><th>Lapangan</th><th>Jenis</th><th>Alasan</th><th>Dibuat oleh</th><th></th></tr></thead><tbody>
        ${rows.map((k) => `<tr><td><b>${fmtDate(k.date, false)}</b></td><td>${hh(k.start_hour)}–${hh(k.end_hour)}</td><td>${k.court_name ? esc(k.court_name) : '<b>Semua lapangan</b>'}</td>
          <td><span class="tag amber">${esc(meta.block_kinds[k.kind] || k.kind)}</span></td><td>${esc(k.reason || '')}</td><td class="small">${esc(k.created_by_name || '—')}</td>
          <td><button class="btn btn-danger btn-sm" data-del="${k.id}">Hapus</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Tidak ada blokir jadwal mendatang.</div>'}`;
    $('add-block').onclick = () => blockDialog({ branch: slug, date: cfg.today }, () => VIEWS.blokir());
    $('view').querySelector('table')?.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-del]'); if (!b || !confirm('Hapus blokir ini? Slot kembali bisa dibooking.')) return;
      try { await call('/admin/blocks/' + b.dataset.del, null, 'DELETE'); SP.toast('Blokir dihapus'); VIEWS.blokir(); } catch (err) { SP.toast(err.message); }
    });
  };
  async function blockDialog({ branch, date }, after) {
    const m = await call('/admin/master?branch=' + encodeURIComponent(branch)).catch(() => null);
    const br = m ? m.branch : branches().find((b) => b.slug === branch);
    const courts = m ? m.courts.filter((c) => c.is_active) : (dayData?.courts || []);
    const body = openDialog(`Blokir jadwal — ${br.name}`, `
      <form id="bf" class="form-grid">
        <div class="field"><label>Lapangan</label><select name="court">${opt('', 'Semua lapangan')}${courts.map((c) => opt(c.id, c.name)).join('')}</select></div>
        <div class="field"><label>Jenis</label><select name="kind">${Object.entries(meta.block_kinds).map(([k, v]) => opt(k, v)).join('')}</select></div>
        <div class="field"><label>Tanggal</label><input type="date" name="date" min="${cfg.today}" value="${date}" required></div>
        <div class="field"><label>Ulangi tiap minggu</label><select name="weeks">${[1, 2, 4, 8, 12, 26].map((n) => opt(n, n === 1 ? 'Tidak' : `${n} minggu`)).join('')}</select></div>
        <div class="field"><label>Dari jam</label><select name="start">${hoursOpts(br.open_hour, br.close_hour - 1, br.open_hour)}</select></div>
        <div class="field"><label>Sampai jam</label><select name="end">${hoursOpts(br.open_hour + 1, br.close_hour, br.open_hour + 2)}</select></div>
        <div class="field span2"><label>Alasan</label><input name="reason" required maxlength="120" placeholder="mis. Ganti rumput sintetis, Turnamen internal"></div>
        <div id="bf-err" class="span2"></div>
        <div class="span2 acts"><button class="btn btn-primary">Blokir</button></div>
      </form>`);
    body.querySelector('#bf').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target;
      try {
        const r = await call('/admin/blocks', { branch, court_id: f.court.value ? Number(f.court.value) : null, kind: f.kind.value, date: f.date.value, repeat_weeks: Number(f.weeks.value), start_hour: Number(f.start.value), end_hour: Number(f.end.value), reason: f.reason.value });
        closeDialog(); SP.toast(`${r.created} blokir dibuat`); after();
      } catch (err) { $('bf-err').innerHTML = SP.errorHtml(err); }
    });
  }

  // ============================================================== LAPORAN PENDAPATAN & OKUPANSI
  VIEWS.laporan = async () => {
    controls({ branch: 'all', period: true, extra: '<button class="btn btn-outline btn-sm" id="r-csv">Unduh CSV</button>' }, () => VIEWS.laporan());
    const r = await call('/admin/reports/revenue?' + params({ branch: fixedBranch() || st.branch, from: st.from, to: st.to }));
    const T = r.totals;
    const maxDay = Math.max(1, ...r.daily.map((d) => d.booking_revenue + d.fnb_revenue));
    const methodsTotal = Object.values(r.methods).reduce((a, b) => a + b, 0) || 1;
    const srcTotal = Object.values(r.sources).reduce((a, b) => a + b.revenue, 0) || 1;
    $('view').innerHTML = `
      <p class="small muted">${fmtDate(r.from, false)} – ${fmtDate(r.to, false)} (${r.days} hari) · ${esc(branchName(fixedBranch() || st.branch))}. Pendapatan booking dihitung per tanggal main untuk booking lunas/selesai; F&amp;B per tanggal pesanan lunas (tanpa PB1).</p>
      <div class="kpi">
        <div class="card"><span>Pendapatan kotor</span><b>${rupiah(T.revenue.gross)}</b></div>
        <div class="card"><span>Refund</span><b class="${T.revenue.refund ? 'danger' : ''}">${rupiah(T.revenue.refund)}</b></div>
        <div class="card"><span>Pendapatan bersih</span><b>${rupiah(T.revenue.net)}</b></div>
        <div class="card"><span>Okupansi lapangan</span><b>${pct(T.occupancy)}</b><span class="small">${num(T.court_hours)} dari ${num(T.capacity_hours)} jam</span></div>
      </div>
      <h3>Per cabang</h3>
      <div class="table-wrap"><table class="data"><thead><tr><th>Cabang</th><th class="num">Booking</th><th class="num">Okupansi</th><th class="num">Lapangan</th><th class="num">Pelatih</th><th class="num">Peralatan</th><th class="num">F&amp;B</th><th class="num">Kotor</th><th class="num">Refund</th><th class="num">Bersih</th><th class="num">Rata² / booking</th><th class="num">Pend. / jam tersedia</th></tr></thead><tbody>
        ${r.branches.map((b) => `<tr><td><b>${esc(b.name)}</b></td><td class="num">${b.bookings}</td><td class="num"><span class="meter"><i style="width:${Math.min(100, b.occupancy)}%"></i></span> ${pct(b.occupancy)}</td>
          <td class="num">${num(b.revenue.court)}</td><td class="num">${num(b.revenue.coach)}</td><td class="num">${num(b.revenue.equipment)}</td><td class="num">${num(b.revenue.fnb)}</td>
          <td class="num"><b>${num(b.revenue.gross)}</b></td><td class="num">${b.revenue.refund ? `(${num(b.revenue.refund)})` : '0'}</td><td class="num"><b>${num(b.revenue.net)}</b></td>
          <td class="num">${num(b.avg_per_booking)}</td><td class="num">${num(b.revpah)}</td></tr>`).join('')}
        ${r.branches.length > 1 ? `<tr class="total"><td>Total</td><td class="num">${T.bookings}</td><td class="num">${pct(T.occupancy)}</td><td class="num">${num(T.revenue.court)}</td><td class="num">${num(T.revenue.coach)}</td><td class="num">${num(T.revenue.equipment)}</td><td class="num">${num(T.revenue.fnb)}</td><td class="num">${num(T.revenue.gross)}</td><td class="num">${T.revenue.refund ? `(${num(T.revenue.refund)})` : '0'}</td><td class="num">${num(T.revenue.net)}</td><td></td><td></td></tr>` : ''}
      </tbody></table></div>
      <h3 class="mt">Pendapatan & okupansi harian</h3>
      <div class="card chart-day"><div class="legend small"><span><i class="lg c1"></i>Booking</span><span><i class="lg c2"></i>F&amp;B</span><span>Angka atas = okupansi</span></div>
        <div class="cbars">${r.daily.map((d) => {
          const tot = d.booking_revenue + d.fnb_revenue;
          return `<div class="cb" title="${fmtDate(d.date, false)} — booking ${rupiah(d.booking_revenue)}, F&B ${rupiah(d.fnb_revenue)}, okupansi ${pct(d.occupancy)}">
            <span class="o">${Math.round(d.occupancy)}%</span><div class="stack" style="height:${Math.round((tot / maxDay) * 100)}%"><i class="c2" style="flex:${d.fnb_revenue}"></i><i class="c1" style="flex:${d.booking_revenue}"></i></div>
            <span class="d">${Number(d.date.slice(8))}</span></div>`;
        }).join('')}</div></div>
      <div class="bo-grid2 mt">
        <section><h3>Okupansi per jam</h3><div class="card heat">${r.by_hour.map((h) => `<div class="hr" title="${hh(h.hour)}: ${h.used} dari ${h.capacity} slot">
          <span>${hh(h.hour)}</span><span class="cell" style="--a:${Math.min(1, h.occupancy / 100 * 1.6 + 0.04)}"></span><b>${pct(h.occupancy)}</b></div>`).join('')}</div></section>
        <section><h3>Per lapangan</h3><div class="table-wrap"><table class="data"><thead><tr><th>Lapangan</th><th class="num">Jam</th><th class="num">Okupansi</th><th class="num">Pendapatan</th></tr></thead><tbody>
          ${r.courts.map((c) => `<tr><td>${esc(c.name)}<div class="small muted">${esc(c.branch_name)}</div></td><td class="num">${c.hours}</td><td class="num">${pct(c.occupancy)}</td><td class="num">${num(c.revenue)}</td></tr>`).join('')}</tbody></table></div>
          <h3 class="mt">Sumber booking</h3>
          <div class="card mix">${Object.entries(r.sources).map(([k, v]) => `<div class="mx"><span>${k === 'walkin' ? 'Walk-in kasir' : 'Online'}</span><span class="meter wide"><i style="width:${(v.revenue / srcTotal) * 100}%"></i></span><b>${v.bookings} · ${rupiah(v.revenue)}</b></div>`).join('') || '<span class="muted small">Belum ada data</span>'}</div>
          <h3 class="mt">Metode pembayaran</h3>
          <div class="card mix">${Object.entries(r.methods).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="mx"><span>${methodLabel(k)}</span><span class="meter wide"><i style="width:${(v / methodsTotal) * 100}%"></i></span><b>${rupiah(v)}</b></div>`).join('') || '<span class="muted small">Belum ada data</span>'}</div>
        </section>
      </div>`;
    $('r-csv').onclick = () => {
      const rows = [['Laporan pendapatan & okupansi', `${r.from} s/d ${r.to}`], [],
        ['Cabang', 'Booking', 'Jam terisi', 'Kapasitas jam', 'Okupansi %', 'Lapangan', 'Pelatih', 'Peralatan', 'F&B', 'Kotor', 'Refund', 'Bersih', 'PB1'],
        ...r.branches.map((b) => [b.name, b.bookings, b.court_hours, b.capacity_hours, b.occupancy, b.revenue.court, b.revenue.coach, b.revenue.equipment, b.revenue.fnb, b.revenue.gross, b.revenue.refund, b.revenue.net, b.pb1]),
        [], ['Tanggal', 'Booking', 'Jam terisi', 'Kapasitas jam', 'Okupansi %', 'Pendapatan booking', 'Pendapatan F&B'],
        ...r.daily.map((d) => [d.date, d.bookings, d.court_hours, d.capacity_hours, d.occupancy, d.booking_revenue, d.fnb_revenue])];
      downloadCsv(`laporan-pendapatan-${r.from}_${r.to}.csv`, rows);
    };
  };

  // ============================================================== LAPORAN KEUANGAN
  const FIN_TABS = [['pnl', 'Laba rugi'], ['balance', 'Neraca'], ['cashflow', 'Arus kas'], ['trial', 'Neraca saldo'], ['journals', 'Jurnal umum']];
  VIEWS.keuangan = async () => {
    const asOf = st.finTab === 'balance';
    controls({ branch: 'all', allLabel: 'Konsolidasi (semua cabang)', period: true, asOf, extra: '<button class="btn btn-outline btn-sm" id="f-csv">CSV</button><button class="btn btn-outline btn-sm" id="f-print">Cetak</button>' }, () => VIEWS.keuangan());
    $('view').innerHTML = `<div class="tabs" id="fin-tabs">${FIN_TABS.map(([k, l]) => `<button data-fin="${k}" class="${st.finTab === k ? 'active' : ''}">${l}</button>`).join('')}</div><div id="fin"></div>`;
    $('fin-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-fin]'); if (b) { st.finTab = b.dataset.fin; VIEWS.keuangan(); } });
    $('f-print').onclick = () => window.print();
    const path = { pnl: 'pnl', balance: 'balance-sheet', cashflow: 'cash-flow', trial: 'trial-balance', journals: 'journals' }[st.finTab];
    const r = await call(`/admin/finance/${path}?` + params({ branch: fixedBranch() || st.branch, from: st.from, to: st.to }));
    const cols = r.branches;
    const multi = cols.length > 1;
    const headCols = `${cols.map((b) => `<th class="num">${esc(b.name.replace(/^SiPadel\s+/, ''))}</th>`).join('')}${multi ? '<th class="num cons">Konsolidasi</th>' : ''}`;
    const valCells = (v, cls = '') => `${cols.map((b) => `<td class="num ${cls}">${acct(v.values[b.id] || 0)}</td>`).join('')}${multi ? `<td class="num cons ${cls}">${acct(v.total)}</td>` : ''}`;
    const scope = `${multi ? 'Konsolidasi ' + cols.length + ' cabang' : esc(cols[0].name)}`;
    let csv = [];
    const csvVals = (label, v) => [label, ...cols.map((b) => v.values[b.id] || 0), ...(multi ? [v.total] : [])];
    const csvHead = (first) => [first, ...cols.map((b) => b.name), ...(multi ? ['Konsolidasi'] : [])];
    let html = '';
    if (st.finTab === 'pnl') {
      html = `<div class="fin-head"><div><h2>Laporan laba rugi</h2><p class="small muted">${scope} · ${fmtDate(r.from, false)} – ${fmtDate(r.to, false)} · basis kas</p></div></div>
        <div class="table-wrap"><table class="data fin"><thead><tr><th>Akun</th>${headCols}</tr></thead><tbody>
        ${r.sections.map((s) => (s.subtotal ? `<tr class="${s.grand ? 'grand' : 'sub'}"><td>${esc(s.title)}</td>${valCells(s.subtotal)}</tr>`
          : `<tr class="sec"><td colspan="${cols.length + 1 + (multi ? 1 : 0)}">${esc(s.title)}</td></tr>${s.lines.map((l) => `<tr><td class="acc"><span class="code">${l.code}</span> ${esc(l.name)}</td>${valCells(l)}</tr>`).join('')}
             <tr class="tot"><td>Jumlah ${esc(s.title.toLowerCase())}</td>${valCells(s.total)}</tr>`)).join('')}
        </tbody></table></div>`;
      csv = [csvHead('Akun')];
      r.sections.forEach((s) => { if (s.subtotal) csv.push(csvVals(s.title, s.subtotal)); else { csv.push([s.title]); s.lines.forEach((l) => csv.push(csvVals(`${l.code} ${l.name}`, l))); csv.push(csvVals('Jumlah ' + s.title, s.total)); } });
    } else if (st.finTab === 'balance') {
      const block = (sec) => `<tr class="sec"><td colspan="${cols.length + 1 + (multi ? 1 : 0)}">${esc(sec.title)}</td></tr>${sec.lines.map((l) => `<tr><td class="acc"><span class="code">${l.code}</span> ${esc(l.name)}</td>${valCells(l)}</tr>`).join('')}<tr class="tot"><td>Jumlah ${esc(sec.title.toLowerCase())}</td>${valCells(sec.total)}</tr>`;
      html = `<div class="fin-head"><div><h2>Neraca</h2><p class="small muted">${scope} · per ${fmtDate(r.as_of)}</p></div>${r.balanced ? '<span class="tag green">Seimbang: aset = kewajiban + ekuitas</span>' : '<span class="tag red">Tidak seimbang</span>'}</div>
        <div class="table-wrap"><table class="data fin"><thead><tr><th>Akun</th>${headCols}</tr></thead><tbody>
        <tr class="grp"><td colspan="${cols.length + 1 + (multi ? 1 : 0)}">ASET</td></tr>${r.assets.map(block).join('')}<tr class="grand"><td>Total aset</td>${valCells(r.total_assets)}</tr>
        <tr class="grp"><td colspan="${cols.length + 1 + (multi ? 1 : 0)}">KEWAJIBAN & EKUITAS</td></tr>${block(r.liabilities)}${block(r.equity)}<tr class="grand"><td>Total kewajiban & ekuitas</td>${valCells(r.total_liabilities_equity)}</tr>
        </tbody></table></div>`;
      csv = [csvHead('Akun')];
      const addSec = (sec) => { csv.push([sec.title]); sec.lines.forEach((l) => csv.push(csvVals(`${l.code} ${l.name}`, l))); csv.push(csvVals('Jumlah ' + sec.title, sec.total)); };
      r.assets.forEach(addSec); csv.push(csvVals('Total aset', r.total_assets)); addSec(r.liabilities); addSec(r.equity); csv.push(csvVals('Total kewajiban & ekuitas', r.total_liabilities_equity));
    } else if (st.finTab === 'cashflow') {
      html = `<div class="fin-head"><div><h2>Laporan arus kas</h2><p class="small muted">${scope} · ${fmtDate(r.from, false)} – ${fmtDate(r.to, false)} · metode langsung</p></div>${r.reconciled ? '<span class="tag green">Cocok dengan saldo kas & bank</span>' : '<span class="tag red">Tidak cocok</span>'}</div>
        <div class="table-wrap"><table class="data fin"><thead><tr><th>Keterangan</th>${headCols}</tr></thead><tbody>
        ${r.groups.map((g) => `<tr class="sec"><td colspan="${cols.length + 1 + (multi ? 1 : 0)}">${esc(g.title)}</td></tr>${g.rows.map((x) => `<tr><td class="acc">${esc(x.label)}</td>${valCells(x)}</tr>`).join('')}<tr class="tot"><td>Kas bersih ${esc(g.title.replace('Arus kas dari ', '').toLowerCase())}</td>${valCells(g.total)}</tr>`).join('')}
        <tr class="sub"><td>Kenaikan (penurunan) kas</td>${valCells(r.net_change)}</tr>
        <tr><td>Saldo kas & bank awal periode</td>${valCells(r.opening)}</tr>
        <tr class="grand"><td>Saldo kas & bank akhir periode</td>${valCells(r.closing)}</tr></tbody></table></div>`;
      csv = [csvHead('Keterangan')];
      r.groups.forEach((g) => { csv.push([g.title]); g.rows.forEach((x) => csv.push(csvVals(x.label, x))); csv.push(csvVals('Kas bersih', g.total)); });
      csv.push(csvVals('Kenaikan (penurunan) kas', r.net_change), csvVals('Saldo awal', r.opening), csvVals('Saldo akhir', r.closing));
    } else if (st.finTab === 'trial') {
      const rows = r.rows.filter((x) => x.debit || x.credit);
      html = `<div class="fin-head"><div><h2>Neraca saldo</h2><p class="small muted">${scope} · s.d. ${fmtDate(r.to)}</p></div>${r.totals.balance_debit === r.totals.balance_credit ? '<span class="tag green">Debit = kredit</span>' : '<span class="tag red">Tidak seimbang</span>'}</div>
        <div class="table-wrap"><table class="data fin"><thead><tr><th>Akun</th><th class="num">Mutasi debit</th><th class="num">Mutasi kredit</th><th class="num">Saldo debit</th><th class="num">Saldo kredit</th></tr></thead><tbody>
        ${rows.map((x) => `<tr><td class="acc"><span class="code">${x.code}</span> ${esc(x.name)}</td><td class="num">${num(x.debit)}</td><td class="num">${num(x.credit)}</td><td class="num">${x.balance_debit ? num(x.balance_debit) : ''}</td><td class="num">${x.balance_credit ? num(x.balance_credit) : ''}</td></tr>`).join('')}
        <tr class="grand"><td>Jumlah</td><td class="num">${num(r.totals.debit)}</td><td class="num">${num(r.totals.credit)}</td><td class="num">${num(r.totals.balance_debit)}</td><td class="num">${num(r.totals.balance_credit)}</td></tr></tbody></table></div>`;
      csv = [['Kode', 'Akun', 'Mutasi debit', 'Mutasi kredit', 'Saldo debit', 'Saldo kredit'], ...rows.map((x) => [x.code, x.name, x.debit, x.credit, x.balance_debit, x.balance_credit])];
    } else {
      const SRC = { booking: 'Booking', fnb: 'Restoran', deposit: 'Titipan', refund: 'Refund', manual: 'Manual', opening: 'Saldo awal', demo: 'Data contoh' };
      html = `<div class="fin-head"><div><h2>Jurnal umum</h2><p class="small muted">${scope} · ${fmtDate(r.from, false)} – ${fmtDate(r.to, false)} · ${r.entries.length} jurnal${r.entries.length >= 300 ? ' (300 terbaru)' : ''}</p></div>
        ${can('finance.journal') ? '<button class="btn btn-primary btn-sm" id="add-journal">+ Jurnal manual</button>' : ''}</div>
        <p class="small muted">Jurnal booking, restoran, titipan, dan refund dibuat otomatis dari transaksi yang sudah dibayar. Beban (gaji, listrik, sewa), pembelian aset, setoran modal, dan HPP dicatat lewat jurnal manual.</p>
        ${r.entries.length ? `<div class="table-wrap"><table class="data fin jr"><thead><tr><th>Tanggal</th><th>No. / sumber</th><th>Akun</th><th class="num">Debit</th><th class="num">Kredit</th><th></th></tr></thead><tbody>
        ${r.entries.map((e) => e.lines.map((l, i) => `<tr class="${i === 0 ? 'first' : ''}">
          ${i === 0 ? `<td rowspan="${e.lines.length + 1}" class="nowrap">${fmtDate(e.date, false)}</td><td rowspan="${e.lines.length + 1}" class="small"><b>#${e.id}</b> ${esc(SRC[e.source_type] || e.source_type)}<div class="muted">${esc(e.branch_name || '')}</div>${e.ref ? `<div>${esc(e.ref)}</div>` : ''}</td>` : ''}
          <td class="acc ${l.credit ? 'cr' : ''}"><span class="code">${l.account_code}</span> ${esc(l.account_name)}</td><td class="num">${l.debit ? num(l.debit) : ''}</td><td class="num">${l.credit ? num(l.credit) : ''}</td>
          ${i === 0 ? `<td rowspan="${e.lines.length + 1}">${can('finance.journal') && ['manual', 'opening', 'demo'].includes(e.source_type) ? `<button class="btn btn-danger btn-sm" data-dj="${e.id}">Hapus</button>` : ''}</td>` : ''}</tr>`).join('') + `<tr class="memo"><td colspan="3" class="small muted">${esc(e.memo || '')}</td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty">Belum ada jurnal di periode ini.</div>'}`;
      csv = [['No', 'Tanggal', 'Cabang', 'Sumber', 'Ref', 'Keterangan', 'Akun', 'Nama akun', 'Debit', 'Kredit']];
      r.entries.forEach((e) => e.lines.forEach((l) => csv.push([e.id, e.date, e.branch_name, e.source_type, e.ref, e.memo, l.account_code, l.account_name, l.debit, l.credit])));
    }
    $('fin').innerHTML = html;
    $('f-csv').onclick = () => downloadCsv(`${st.finTab}-${multi ? 'konsolidasi' : cols[0].slug}-${r.to || r.as_of}.csv`, csv);
    $('add-journal')?.addEventListener('click', journalDialog);
    $('fin').querySelector('.jr')?.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-dj]'); if (!b || !confirm('Hapus jurnal ini?')) return;
      try { await call('/admin/finance/journals/' + b.dataset.dj, null, 'DELETE'); SP.toast('Jurnal dihapus'); VIEWS.keuangan(); } catch (err) { SP.toast(err.message); }
    });
  };

  function journalDialog() {
    const accOpts = (sel) => meta.accounts.map((a) => opt(a.code, `${a.code} ${a.name}`, sel)).join('');
    const line = (acc, d, c) => `<div class="jl"><select name="acc">${accOpts(acc)}</select><input name="d" type="number" min="0" placeholder="Debit" value="${d || ''}"><input name="c" type="number" min="0" placeholder="Kredit" value="${c || ''}"><button type="button" class="btn btn-outline btn-sm" data-rm aria-label="Hapus baris">✕</button></div>`;
    const body = openDialog('Jurnal manual', `
      <form id="jf">
        <div class="form-grid">
          <div class="field"><label>Cabang</label><select name="branch">${(fixedBranch() ? branches().filter((b) => b.slug === fixedBranch()) : branches()).map((b) => opt(b.slug, b.name, st.branch)).join('')}</select></div>
          <div class="field"><label>Tanggal</label><input type="date" name="date" value="${cfg.today}" required></div>
          <div class="field span2"><label>Keterangan</label><input name="memo" required maxlength="200" placeholder="mis. Bayar listrik Desember"></div>
        </div>
        <div class="jls" id="jls">${line('6-1200', '', '')}${line('1-1200', '', '')}</div>
        <div class="row-between"><button type="button" class="btn btn-outline btn-sm" id="jl-add">+ Baris</button><span class="small" id="jl-bal"></span></div>
        <div id="jf-err"></div>
        <div class="acts" style="margin-top:1rem"><button class="btn btn-primary">Simpan jurnal</button></div>
      </form>`, true);
    const f = body.querySelector('#jf');
    const bal = () => {
      let d = 0; let c = 0;
      f.querySelectorAll('.jl').forEach((r) => { d += Number(r.querySelector('[name=d]').value || 0); c += Number(r.querySelector('[name=c]').value || 0); });
      $('jl-bal').innerHTML = `Debit ${num(d)} · Kredit ${num(c)} ${d === c && d > 0 ? '<span class="tag green">Seimbang</span>' : '<span class="tag amber">Belum seimbang</span>'}`;
    };
    f.addEventListener('input', bal); bal();
    $('jl-add').onclick = () => { $('jls').insertAdjacentHTML('beforeend', line('', '', '')); bal(); };
    $('jls').addEventListener('click', (e) => { if (e.target.closest('[data-rm]') && f.querySelectorAll('.jl').length > 2) { e.target.closest('.jl').remove(); bal(); } });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const lines = [...f.querySelectorAll('.jl')].map((r) => ({ account_code: r.querySelector('[name=acc]').value, debit: Number(r.querySelector('[name=d]').value || 0), credit: Number(r.querySelector('[name=c]').value || 0) }));
      try { await call('/admin/finance/journals', { branch: f.branch.value, date: f.date.value, memo: f.memo.value, lines }); closeDialog(); SP.toast('Jurnal disimpan'); st.finTab = 'journals'; VIEWS.keuangan(); } catch (err) { $('jf-err').innerHTML = SP.errorHtml(err); }
    });
  }

  // ============================================================== PENGGUNA & PERAN
  VIEWS.pengguna = async () => {
    const users = await call('/admin/users');
    const roles = Object.entries(meta.roles);
    $('view').innerHTML = `
      <div class="row-between"><h3>Akun staf</h3><button class="btn btn-primary btn-sm" id="add-user">+ Tambah pengguna</button></div>
      <div class="table-wrap"><table class="data"><thead><tr><th>Nama</th><th>Username</th><th>Peran</th><th>Cabang</th><th>Status</th><th>Login terakhir</th><th></th></tr></thead><tbody>
        ${users.map((u) => `<tr class="${u.is_active ? '' : 'dim'}"><td><b>${esc(u.name)}</b></td><td>${esc(u.username)}</td><td><span class="tag ${u.role === 'owner' ? 'teal' : u.role === 'finance' ? 'blue' : u.role === 'manager' ? 'lime' : 'gray'}">${esc(u.role_label)}</span></td>
          <td>${u.branch ? esc(u.branch.name) : 'Semua cabang'}</td><td>${u.is_active ? '<span class="tag green">Aktif</span>' : '<span class="tag gray">Nonaktif</span>'}</td>
          <td class="small">${u.last_login_at ? fmtDateTime(u.last_login_at) : '—'}</td><td><button class="btn btn-outline btn-sm" data-uid="${u.id}">Ubah</button></td></tr>`).join('')}
      </tbody></table></div>
      <h3 class="mt">Hak akses per peran</h3>
      <div class="table-wrap"><table class="data matrix"><thead><tr><th>Fitur</th>${roles.map(([, r]) => `<th class="c">${esc(r.label)}</th>`).join('')}</tr></thead><tbody>
        ${Object.entries(meta.permissions).map(([p, label]) => `<tr><td>${esc(label)}</td>${roles.map(([, r]) => `<td class="c">${r.perms.includes(p) ? '<span class="yes" aria-label="ya">✓</span>' : '<span class="no" aria-label="tidak">–</span>'}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>
      <p class="small muted">${roles.map(([, r]) => `<b>${esc(r.label)}</b>: ${esc(r.desc)}`).join(' ')} Manajer dan kasir hanya melihat data cabangnya.</p>`;
    $('add-user').onclick = () => userDialog(null);
    $('view').querySelector('table').addEventListener('click', (e) => { const b = e.target.closest('[data-uid]'); if (b) userDialog(users.find((u) => u.id === Number(b.dataset.uid))); });
  };
  function userDialog(u) {
    const body = openDialog(u ? `Ubah ${u.name}` : 'Tambah pengguna', `
      <form id="uf" class="form-grid">
        ${u ? '' : '<div class="field"><label>Username</label><input name="username" required pattern="[a-z0-9._-]{3,30}" autocapitalize="none" placeholder="mis. kasir.dago"></div>'}
        <div class="field ${u ? 'span2' : ''}"><label>Nama</label><input name="name" required maxlength="60" value="${esc(u?.name || '')}"></div>
        <div class="field"><label>Peran</label><select name="role">${Object.entries(meta.roles).map(([k, r]) => opt(k, r.label, u?.role || 'kasir')).join('')}</select></div>
        <div class="field"><label>Cabang</label><select name="branch">${opt('', 'Semua cabang', u?.branch?.slug || '')}${branches().map((b) => opt(b.slug, b.name, u?.branch?.slug)).join('')}</select></div>
        <div class="field span2"><label>${u ? 'Reset password (kosongkan bila tidak diubah)' : 'Password awal'}</label><input name="password" type="password" minlength="8" ${u ? '' : 'required'} autocomplete="new-password"></div>
        ${u ? `<label class="span2 check"><input type="checkbox" name="active" ${u.is_active ? 'checked' : ''}> Akun aktif</label>` : ''}
        <p class="span2 small muted" id="role-desc"></p>
        <div id="uf-err" class="span2"></div>
        <div class="span2 acts"><button class="btn btn-primary">${u ? 'Simpan' : 'Buat akun'}</button></div>
      </form>`);
    const f = body.querySelector('#uf');
    const desc = () => { $('role-desc').textContent = meta.roles[f.role.value].desc + (['manager', 'kasir'].includes(f.role.value) ? ' Wajib memilih cabang.' : ''); };
    f.role.addEventListener('change', desc); desc();
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = { name: f.name.value, role: f.role.value, branch: f.branch.value || null };
      if (f.password.value) data.password = f.password.value;
      if (u) data.is_active = f.active.checked; else data.username = f.username.value;
      try { await call(u ? '/admin/users/' + u.id : '/admin/users', data); closeDialog(); SP.toast('Pengguna disimpan'); VIEWS.pengguna(); } catch (err) { $('uf-err').innerHTML = SP.errorHtml(err); }
    });
  }

  // ============================================================== LOG AKTIVITAS
  VIEWS.audit = async () => {
    const rows = await call('/admin/audit?limit=300');
    $('view').innerHTML = rows.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Waktu</th><th>Pengguna</th><th>Aksi</th><th>Objek</th><th>Detail</th><th>Cabang</th></tr></thead><tbody>
      ${rows.map((a) => `<tr><td class="small nowrap">${fmtDateTime(a.created_at)}</td><td>${esc(a.username || '—')}</td><td><span class="tag">${esc(a.action)}</span></td><td>${esc(a.entity || '')}</td><td class="small">${esc(a.detail || '')}</td><td class="small">${esc(a.branch_name || '—')}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Belum ada aktivitas.</div>';
  };

  // ============================================================== AKUN SAYA
  VIEWS.akun = async () => {
    $('view').innerHTML = `<div class="card narrow"><dl class="kv"><dt>Nama</dt><dd>${esc(me.name)}</dd><dt>Username</dt><dd>${esc(me.username)}</dd><dt>Peran</dt><dd>${esc(me.role_label)}</dd><dt>Cabang</dt><dd>${me.branch ? esc(me.branch.name) : 'Semua cabang'}</dd></dl>
      <h3 class="mt">Ganti password</h3>
      <form id="pf"><div class="field"><label>Password lama</label><input type="password" name="old" required autocomplete="current-password"></div>
      <div class="field"><label>Password baru (min. 8 karakter)</label><input type="password" name="new" minlength="8" required autocomplete="new-password"></div>
      <div id="pf-err"></div><button class="btn btn-primary">Simpan password</button></form></div>`;
    $('pf').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await call('/admin/me/password', { old_password: e.target.old.value, new_password: e.target.new.value }); e.target.reset(); SP.toast('Password diganti'); } catch (err) { $('pf-err').innerHTML = SP.errorHtml(err); }
    });
  };

  // Setiap render memakai elemen #view baru agar event listener tidak menumpuk antar-tampilan.
  for (const k of Object.keys(VIEWS)) {
    const fn = VIEWS[k];
    VIEWS[k] = (...a) => {
      const old = $('view');
      const fresh = old.cloneNode(false);
      fresh.innerHTML = old.innerHTML;
      old.replaceWith(fresh);
      return fn(...a);
    };
  }

  boot();
})();
