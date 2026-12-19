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
  };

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
    qris: 'QRIS', transfer_bca: 'Transfer BCA (Virtual Account)', transfer_mandiri: 'Transfer Mandiri (Virtual Account)',
    ewallet: 'E-Wallet (GoPay/OVO/DANA)', kasir: 'Bayar di kasir',
  };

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
            <a href="/booking" class="btn btn-primary">Booking</a>
          </span>
        </nav>
      </div>`;
    document.body.prepend(header);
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
    FNB_STATUS, fnbStatusTag, payTag, SERVICE_LABEL, dishIcon,
  };
})();
