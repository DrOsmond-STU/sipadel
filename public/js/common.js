/* Utilitas bersama untuk semua halaman SiPadel */
(function () {
  'use strict';

  const NAV = [
    ['/', 'Beranda'],
    ['/cabang', 'Cabang & Fasilitas'],
    ['/jadwal', 'Jadwal'],
    ['/peralatan', 'Sewa Peralatan'],
    ['/pelatih', 'Pelatih'],
    ['/restoran', 'Restoran'],
  ];

  /** Teks besar bergaris di belakang judul halaman. */
  const MARK = {
    '/cabang': 'CABANG', '/cabang-detail': 'CABANG', '/jadwal': 'JADWAL', '/peralatan': 'ALAT', '/pelatih': 'PELATIH',
    '/restoran': 'RESTO', '/booking': 'BOOKING', '/cek-booking': 'PESANAN', '/admin': 'ADMIN',
    '/pesanan': 'BAYAR', '/tiket': 'TIKET',
  };

  const CART_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h9.2a1 1 0 0 0 1-.8L21 8H6.2"/><circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/></svg>';
  const LOGO = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"><ellipse cx="10" cy="9" rx="6.5" ry="7"/><path d="M14.5 14 20 20"/><circle cx="19" cy="6" r="1.8" fill="#E6F04A" stroke="none"/></svg>';

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function rupiah(n) {
    return 'Rp' + Number(n || 0).toLocaleString('id-ID');
  }

  function hh(h) {
    return String(h).padStart(2, '0') + '.00';
  }

  const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const DAYS_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

  function parseDate(s) { return new Date(s + 'T00:00:00Z'); }
  function fmtDate(s, withDay = true) {
    const d = parseDate(s);
    const base = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    return withDay ? `${DAYS[d.getUTCDay()]}, ${base}` : base;
  }
  function addDays(s, n) {
    const d = parseDate(s);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  /** "2026-12-08 04:01:11" (UTC dari SQLite) → Date */
  function parseUtc(s) { return new Date(String(s).replace(' ', 'T') + 'Z'); }
  function fmtDateTime(s) {
    if (!s) return '-';
    return parseUtc(s).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' });
  }

  class ApiError extends Error {
    constructor(message, status, details) { super(message); this.status = status; this.details = details || []; }
  }

  async function api(path, opts = {}) {
    const init = { method: opts.method || (opts.body ? 'POST' : 'GET'), headers: {} };
    if (opts.body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    if (opts.token) init.headers.Authorization = 'Bearer ' + opts.token;
    let res;
    try { res = await fetch('/api' + path, init); } catch (e) { throw new ApiError('Tidak dapat terhubung ke server', 0); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data.error || 'Terjadi kesalahan', res.status, data.details);
    return data;
  }

  let configPromise;
  function getConfig() {
    if (!configPromise) configPromise = api('/config');
    return configPromise;
  }

  function errorHtml(err) {
    const details = (err.details || []).map((d) => `<li>${esc(d)}</li>`).join('');
    return `<div class="alert alert-error"><b>${esc(err.message)}</b>${details ? `<ul>${details}</ul>` : ''}</div>`;
  }

  function loadingHtml(text = 'Memuat data…') {
    return `<div class="loading"><div class="spinner"></div>${esc(text)}</div>`;
  }

  let toastTimer;
  function toast(msg) {
    let el = document.querySelector('.toast');
    if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function qs(name) { return new URLSearchParams(location.search).get(name); }

  const STATUS = {
    pending: ['Menunggu Pembayaran', 'amber'],
    paid: ['Lunas / Terkonfirmasi', 'green'],
    completed: ['Selesai', 'blue'],
    cancelled: ['Dibatalkan', 'red'],
    expired: ['Kedaluwarsa', 'red'],
  };
  function statusTag(s) {
    const [label, color] = STATUS[s] || [s, ''];
    return `<span class="tag ${color}">${esc(label)}</span>`;
  }

  /** Status dapur pesanan restoran (F&B). */
  const FNB_STATUS = {
    received: ['Pesanan diterima', 'amber', '🧾'],
    preparing: ['Sedang disiapkan', 'blue', '👨‍🍳'],
    ready: ['Siap disajikan', 'teal', '🛎️'],
    served: ['Sudah disajikan', 'green', '✅'],
    cancelled: ['Dibatalkan', 'red', '✖️'],
  };
  function fnbStatusTag(s) {
    const [label, color] = FNB_STATUS[s] || [s, ''];
    return `<span class="tag ${color}">${esc(label)}</span>`;
  }
  function payTag(p) {
    return p === 'paid' ? '<span class="tag green">Lunas</span>' : '<span class="tag amber">Belum bayar</span>';
  }
  const SERVICE_LABEL = { dine_in: '🍽️ Makan di restoran', court: '🎾 Antar ke lapangan', takeaway: '🛍️ Bawa pulang' };

  /** Ikon hidangan berdasarkan kategori/nama menu. */
  function dishIcon(m) {
    const t = `${m.category} ${m.name}`.toLowerCase();
    // \b agar kata tidak cocok di tengah kata lain (mis. "latte" di "platter", "tea" di "steak").
    const rules = [
      [/\b(kopi|coffee|latte|espresso|cold brew|cappuccino)\b/, '☕'], [/\b(smoothie|jus|juice|shake)\b/, '🥤'], [/\b(teh|tea)\b/, '🍵'],
      [/\b(kelapa|coconut)\b/, '🥥'], [/\b(mocktail|mojito|soda|lemonade)\b/, '🍹'], [/\b(air mineral|isotonic|water)\b/, '💧'],
      [/\bsalad\b/, '🥗'], [/\b(toast|roti|sandwich)\b/, '🥪'], [/\b(fries|kentang)\b/, '🍟'], [/\b(pisang|banana)\b/, '🍌'],
      [/\b(udang|shrimp|cumi|calamari|seafood|ikan|fish|poke|salmon)\b/, '🦐'], [/\b(mie|noodle|pasta)\b/, '🍜'],
      [/\b(sapi|beef|bulgogi|burger|steak)\b/, '🍔'], [/\b(ayam|chicken|wings)\b/, '🍗'], [/\b(nasi|rice|bowl)\b/, '🍛'],
      [/\b(tahu|tempe|gorengan|cireng|batagor|siomay)\b/, '🥟'], [/\b(minuman|minum|drink)\b/, '🥤'], [/\bsnack\b/, '🍿'],
    ];
    // Nama hidangan lebih spesifik daripada kategorinya.
    for (const text of [m.name.toLowerCase(), t]) for (const [re, ico] of rules) if (re.test(text)) return ico;
    return '🍽️';
  }

  const PAYMENT_LABEL = {
    qris: 'QRIS', va_bca: 'BCA Virtual Account', va_bni: 'BNI Virtual Account', va_bri: 'BRI Virtual Account',
    va_mandiri: 'Mandiri Bill Payment', va_permata: 'Permata Virtual Account',
    transfer_bca: 'Transfer BCA (Virtual Account)', transfer_mandiri: 'Transfer Mandiri (Virtual Account)',
    ewallet: 'E-Wallet (GoPay/OVO/DANA)', kasir: 'Bayar di kasir',
  };

  // ------------------------------------------------------------ keranjang
  /**
   * Keranjang booking disimpan di perangkat. Isinya slot per jam:
   * { branch, branch_name, date, court_id, court_name, hour, price } — slot berurutan di lapangan
   * yang sama digabung menjadi satu booking saat checkout. `extras` menyimpan pelatih/alat per booking,
   * `solo` berisi sewa pelatih/alat tanpa lapangan.
   */
  const CART_KEY = 'sipadel_cart_v1';
  const cart = {
    read() {
      try {
        const c = JSON.parse(localStorage.getItem(CART_KEY)) || {};
        return { slots: c.slots || [], extras: c.extras || {}, solo: c.solo || [] };
      } catch { return { slots: [], extras: {}, solo: [] }; }
    },
    write(c) {
      localStorage.setItem(CART_KEY, JSON.stringify(c));
      document.dispatchEvent(new CustomEvent('sp-cart'));
      updateCartBadge();
    },
    clear() { cart.write({ slots: [], extras: {}, solo: [] }); },
    count() { return cart.groups().length + cart.read().solo.length; },
    key: (s) => `${s.branch}|${s.date}|${s.court_id}|${s.hour}`,
    has(s) { return cart.read().slots.some((x) => cart.key(x) === cart.key(s)); },
    toggle(s) {
      const c = cart.read();
      const i = c.slots.findIndex((x) => cart.key(x) === cart.key(s));
      if (i >= 0) c.slots.splice(i, 1); else c.slots.push(s);
      cart.write(c);
      return i < 0;
    },
    /** Gabungkan slot per jam menjadi booking (maks. `max` jam berurutan per booking). */
    groups(max = 4) {
      const c = cart.read();
      const sorted = [...c.slots].sort((a, b) => (a.date + a.branch + a.court_id).localeCompare(b.date + b.branch + b.court_id) || a.hour - b.hour);
      const out = [];
      for (const s of sorted) {
        const g = out[out.length - 1];
        if (g && g.branch === s.branch && g.date === s.date && g.court_id === s.court_id && g.end_hour === s.hour && g.end_hour - g.start_hour < max) {
          g.end_hour += 1; g.price += s.price || 0;
        } else {
          out.push({ branch: s.branch, branch_name: s.branch_name, date: s.date, court_id: s.court_id, court_name: s.court_name,
            start_hour: s.hour, end_hour: s.hour + 1, price: s.price || 0 });
        }
      }
      // Pelatih/alat ikut booking yang mencakup jam awal tempat ia ditambahkan.
      for (const g of out) {
        const k = Object.keys(c.extras).find((key) => {
          const [b, d, court, h] = key.split('|');
          return b === g.branch && d === g.date && Number(court) === g.court_id && Number(h) >= g.start_hour && Number(h) < g.end_hour;
        });
        g.extraKey = k || `${g.branch}|${g.date}|${g.court_id}|${g.start_hour}`;
        g.extras = (k && c.extras[k]) || {};
      }
      return out;
    },
    setExtras(extraKey, extras) {
      const c = cart.read();
      if (!extras || (!extras.coach_id && !Object.keys(extras.equipment || {}).length)) delete c.extras[extraKey];
      else c.extras[extraKey] = extras;
      cart.write(c);
    },
    /** Item siap kirim ke API (/cart/quote, /orders). */
    items(max) {
      const c = cart.read();
      const eq = (m) => Object.entries(m || {}).map(([id, qty]) => ({ id: Number(id), qty }));
      return [
        ...cart.groups(max).map((g) => ({
          branch: g.branch, date: g.date, start_hour: g.start_hour, end_hour: g.end_hour, court_id: g.court_id,
          coach_id: g.extras.coach_id || null, equipment: eq(g.extras.equipment),
        })),
        ...c.solo.map((x) => ({ branch: x.branch, date: x.date, start_hour: x.start_hour, end_hour: x.end_hour, court_id: null,
          coach_id: x.coach_id || null, equipment: eq(x.equipment), related_code: x.related_code || '' })),
      ];
    },
  };

  function updateCartBadge() {
    const n = cart.count();
    document.querySelectorAll('.cart-count').forEach((el) => { el.textContent = n; el.hidden = !n; });
  }
  window.addEventListener('storage', (e) => { if (e.key === CART_KEY) updateCartBadge(); });

  /**
   * Pantau data secara berkala (real-time ringan): jalan saat tab terlihat, langsung segarkan
   * ketika tab kembali aktif. Mengembalikan fungsi untuk berhenti.
   */
  function live(fn, ms) {
    let timer = null;
    let stopped = false;
    const run = async () => {
      if (stopped) return;
      if (!document.hidden) { try { await fn(); } catch { /* coba lagi berikutnya */ } }
      timer = setTimeout(run, ms);
    };
    const onVis = () => { if (!document.hidden && !stopped) { clearTimeout(timer); run(); } };
    document.addEventListener('visibilitychange', onVis);
    timer = setTimeout(run, ms);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVis); };
  }

  function agoText(ts) {
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    return s < 5 ? 'baru saja' : s < 60 ? `${s} detik lalu` : `${Math.floor(s / 60)} menit lalu`;
  }

  function initials(name) {
    return name.replace(/^Coach\s+/i, '').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  }
  function stars(r) {
    const full = Math.round(r);
    return '★'.repeat(full) + '☆'.repeat(5 - full);
  }

  /** Simpan kode booking di perangkat ini agar mudah dicek lagi. */
  const MY_KEY = 'sipadel_my_bookings';
  function rememberBooking(code, phone) {
    const list = myBookings().filter((b) => b.code !== code);
    list.unshift({ code, phone, at: Date.now() });
    localStorage.setItem(MY_KEY, JSON.stringify(list.slice(0, 10)));
  }
  function myBookings() {
    try { return JSON.parse(localStorage.getItem(MY_KEY)) || []; } catch { return []; }
  }

  function renderChrome() {
    const path = location.pathname.replace(/\.html$/, '').replace(/\/index$/, '/') || '/';
    const header = document.createElement('header');
    header.className = 'site-header' + (document.querySelector('.hero') ? ' over-hero' : '');
    if (document.body.dataset.admin !== undefined) {
      header.classList.add('bo-header');
      header.innerHTML = `<div class="container bar"><a href="/" class="brand"><span class="logo">${LOGO}</span><span>Si<b>Padel</b></span></a>
        <span class="bo-tag">Back office</span><a href="/" class="btn btn-outline btn-sm bo-site">Lihat situs</a></div>`;
      document.body.prepend(header);
      return;
    }
    const hero = document.querySelector('.page-hero');
    if (hero && !hero.dataset.mark && MARK[path]) hero.dataset.mark = MARK[path];
    header.innerHTML = `
      <div class="container bar">
        <a href="/" class="brand"><span class="logo">${LOGO}</span><span>Si<b>Padel</b></span></a>
        <button class="menu-toggle" aria-label="Buka menu">☰</button>
        <nav class="nav">
          ${NAV.map(([href, label]) => `<a href="${href}" class="${path === href ? 'active' : ''}">${label}</a>`).join('')}
          <span class="nav-cta">
            <a href="/cek-booking" class="btn btn-outline">Cek Pesanan</a>
            <a href="/booking#keranjang" class="btn btn-outline cart-link" aria-label="Keranjang booking">${CART_ICON}<span class="cart-count" hidden>0</span></a>
            <a href="/booking" class="btn btn-primary">Booking</a>
          </span>
        </nav>
      </div>`;
    document.body.prepend(header);
    updateCartBadge();
    header.querySelector('.menu-toggle').addEventListener('click', () => header.querySelector('.nav').classList.toggle('open'));

    if (document.body.dataset.noFooter !== undefined) return;
    const footer = document.createElement('footer');
    footer.className = 'site-footer';
    footer.innerHTML = `
      <div class="container">
        <div class="cols">
          <div>
            <a href="/" class="brand"><span class="logo">${LOGO}</span><span>Si<b>Padel</b></span></a>
            <p style="margin:1rem 0 0;max-width:30ch">Booking lapangan, sewa peralatan, pelatih, dan restoran padel dalam satu tempat.</p>
            <div class="foot-cta"><a href="/booking" class="btn btn-accent">Booking lapangan</a><a href="/jadwal" class="btn btn-outline">Lihat jadwal</a></div>
          </div>
          <div><h4>Layanan</h4>
            <a href="/booking">Booking lapangan</a><a href="/peralatan">Sewa peralatan</a>
            <a href="/pelatih">Sewa pelatih</a><a href="/restoran">Pesan makanan &amp; minuman</a>
            <a href="/jadwal">Jadwal lapangan</a></div>
          <div><h4>Informasi</h4>
            <a href="/cabang">Cabang &amp; fasilitas</a><a href="/#tentang">Tentang padel</a>
            <a href="/#faq">Pertanyaan umum</a><a href="/cek-booking">Cek booking / pesanan</a></div>
          <div><h4>Hubungi kami</h4>
            <a href="mailto:halo@sipadel.id">halo@sipadel.id</a><a href="/cabang">Kontak tiap cabang</a>
            <a href="/admin">Login admin</a></div>
        </div>
        <div class="copy"><span>© ${new Date().getFullYear()} SiPadel. Data cabang, harga &amp; pelatih di aplikasi ini adalah contoh.</span><span>Sistem Informasi Padel</span></div>
      </div>`;
    document.body.appendChild(footer);
  }

  document.addEventListener('DOMContentLoaded', renderChrome);

  window.SP = {
    esc, rupiah, hh, fmtDate, addDays, parseUtc, fmtDateTime, api, getConfig, errorHtml, loadingHtml, toast, qs,
    statusTag, STATUS, PAYMENT_LABEL, initials, stars, DAYS, DAYS_SHORT, rememberBooking, myBookings,
    FNB_STATUS, fnbStatusTag, payTag, SERVICE_LABEL, dishIcon, cart, live, agoText, MONTHS,
  };
})();
