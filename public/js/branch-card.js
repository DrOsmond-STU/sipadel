/* Kartu cabang yang dipakai di beranda & halaman cabang */
(function () {
  'use strict';
  const { esc, rupiah, hh } = SP;

  SP.branchCard = function branchCard(b) {
    return `
      <article class="card branch-card hover">
        <div class="top" style="background:linear-gradient(135deg, ${esc(b.color)}, ${esc(b.color)}cc)">
          <span class="city">📍 ${esc(b.city)}</span>
          <h3>${esc(b.name)}</h3>
        </div>
        <div class="body">
          <p class="muted small" style="margin:0">${esc(b.address)}</p>
          <div class="meta">
            <span class="tag teal">🕒 ${hh(b.open_hour)}–${hh(b.close_hour)}</span>
            <span class="tag">${b.court_count} lapangan</span>
            ${b.indoor_count ? `<span class="tag blue">${b.indoor_count} indoor</span>` : ''}
            ${b.outdoor_count ? `<span class="tag lime">${b.outdoor_count} outdoor</span>` : ''}
            <span class="tag">🧑‍🏫 ${b.coach_count} pelatih</span>
            ${b.restaurant_name ? `<span class="tag amber">🍽️ ${esc(b.restaurant_name)}</span>` : ''}
          </div>
          <div class="price">mulai ${rupiah(b.min_price)} <small>/ jam</small></div>
          <div class="actions">
            <a class="btn btn-outline btn-sm" href="/cabang-detail?c=${encodeURIComponent(b.slug)}">Detail & Fasilitas</a>
            <a class="btn btn-outline btn-sm" href="/jadwal?c=${encodeURIComponent(b.slug)}">Jadwal</a>
            <a class="btn btn-primary btn-sm" href="/booking?c=${encodeURIComponent(b.slug)}">Booking</a>
          </div>
        </div>
      </article>`;
  };
})();
