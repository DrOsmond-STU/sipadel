'use strict';
/**
 * Data contoh (dummy) untuk SiPadel. Semua nama cabang, alamat, pelatih dan harga
 * adalah fiktif — silakan ganti dengan data asli bisnis Anda.
 */

const BRANCHES = [
  {
    slug: 'kemang',
    name: 'SiPadel Kemang',
    city: 'Jakarta Selatan',
    address: 'Jl. Kemang Raya No. 88, Bangka, Mampang Prapatan, Jakarta Selatan',
    phone: '021-7190088',
    whatsapp: '6281200000001',
    open_hour: 6,
    close_hour: 23,
    color: '#0f766e',
    description:
      'Cabang pertama SiPadel dengan 4 lapangan indoor ber-AC, cocok untuk main sepulang kerja. Dilengkapi restoran all-day dining dan lounge untuk nonton pertandingan.',
    courts: [
      { name: 'Court 1 — Panorama', type: 'indoor', surface: 'Artificial grass (Mondo)', description: 'Kaca panoramic 12 mm, pencahayaan LED anti-silau.', price: 350000, peak: 450000 },
      { name: 'Court 2 — Panorama', type: 'indoor', surface: 'Artificial grass (Mondo)', description: 'Kaca panoramic 12 mm, pencahayaan LED anti-silau.', price: 350000, peak: 450000 },
      { name: 'Court 3 — Classic', type: 'indoor', surface: 'Artificial grass', description: 'Lapangan standar WPT dengan dinding kaca klasik.', price: 300000, peak: 400000 },
      { name: 'Court 4 — Center Court', type: 'indoor', surface: 'Artificial grass (Mondo)', description: 'Center court dengan tribun 60 kursi, dipakai untuk turnamen.', price: 400000, peak: 550000 },
    ],
    facilities: [
      ['Parkir Luas', '🅿️', 'Parkir mobil 60 slot & motor, gratis untuk pemain.'],
      ['Ruang Ganti & Shower', '🚿', 'Ruang ganti pria/wanita dengan shower air panas dan handuk.'],
      ['Loker', '🔐', 'Loker digital gratis selama bermain.'],
      ['Pro Shop', '🛍️', 'Jual raket, bola, grip, sepatu dan apparel padel.'],
      ['Lounge & Viewing Deck', '🛋️', 'Area santai ber-AC menghadap Center Court.'],
      ['Musala', '🕌', 'Musala bersih dengan perlengkapan salat.'],
      ['Wi-Fi Gratis', '📶', 'Internet cepat di seluruh area.'],
      ['Restoran', '🍽️', 'All-day dining "The Bandeja Kitchen".'],
    ],
    restaurant: {
      name: 'The Bandeja Kitchen',
      description: 'All-day dining dengan menu sehat untuk atlet, kopi spesialti, dan comfort food Indonesia.',
      open_hour: 7,
      close_hour: 23,
      menu: [
        ['Nasi Goreng Kampung', 'Makanan Utama', 55000, 'Nasi goreng, telur mata sapi, ayam suwir, kerupuk.', 1],
        ['Grilled Chicken Rice Bowl', 'Makanan Utama', 68000, 'Dada ayam panggang, brown rice, sayur kukus.', 1],
        ['Beef Bulgogi Bowl', 'Makanan Utama', 78000, 'Daging sapi bulgogi, nasi, kimchi, telur.', 0],
        ['Caesar Salad', 'Salad & Light', 52000, 'Romaine, parmesan, crouton, saus caesar.', 0],
        ['Avocado Toast', 'Salad & Light', 48000, 'Sourdough, alpukat, telur poached.', 0],
        ['French Fries', 'Snack', 32000, 'Kentang goreng dengan saus truffle mayo.', 0],
        ['Pisang Goreng Keju', 'Snack', 30000, 'Pisang goreng renyah, keju, susu kental manis.', 0],
        ['Iced Kopi Susu Gula Aren', 'Minuman', 28000, 'Espresso, susu segar, gula aren.', 1],
        ['Protein Smoothie', 'Minuman', 45000, 'Pisang, peanut butter, whey protein, susu oat.', 1],
        ['Isotonic / Air Mineral', 'Minuman', 15000, 'Minuman dingin untuk rehidrasi.', 0],
      ],
    },
    equipment: [
      ['Raket Padel Standar', 'Raket', 50000, 20, 'Raket round-shape, cocok untuk pemula.', '🏓'],
      ['Raket Padel Premium', 'Raket', 100000, 10, 'Raket carbon diamond-shape (Bullpadel/Head/Babolat).', '🏓'],
      ['Bola Padel (1 kaleng isi 3)', 'Bola', 75000, 40, 'Bola baru, harga per kaleng (bola untuk dibawa pulang).', '🎾'],
      ['Sepatu Padel', 'Sepatu', 40000, 16, 'Sepatu sol herringbone, ukuran 38–45.', '👟'],
      ['Handuk', 'Lainnya', 15000, 50, 'Handuk olahraga bersih.', '🧺'],
    ],
    coaches: [
      { name: 'Coach Rizky Pratama', level: 'Head Coach', specialty: 'Teknik dasar & taktik ganda', bio: 'Mantan atlet tenis nasional, bersertifikat FIP Level 2.', exp: 8, rating: 4.9, price: 400000, days: '1,2,3,4,5,6', start: 7, end: 21, lang: 'Indonesia, English' },
      { name: 'Coach Maria Santos', level: 'Senior Coach', specialty: 'Bandeja, vibora & permainan dinding', bio: 'Pelatih asal Spanyol yang telah melatih di Madrid selama 6 tahun.', exp: 10, rating: 5.0, price: 550000, days: '2,3,4,5,6,0', start: 8, end: 20, lang: 'English, Español' },
      { name: 'Coach Dimas Aditya', level: 'Coach', specialty: 'Kelas pemula & anak-anak', bio: 'Sabar dan menyenangkan, spesialis pemain yang baru mengenal padel.', exp: 3, rating: 4.7, price: 250000, days: '1,2,3,4,5,6,0', start: 6, end: 22, lang: 'Indonesia' },
    ],
  },
  {
    slug: 'pik',
    name: 'SiPadel PIK',
    city: 'Jakarta Utara',
    address: 'Jl. Pantai Indah Kapuk Boulevard Blok C No. 12, Kamal Muara, Jakarta Utara',
    phone: '021-50910012',
    whatsapp: '6281200000002',
    open_hour: 6,
    close_hour: 24,
    color: '#1d4ed8',
    description:
      'Padel club bernuansa pantai dengan 3 lapangan outdoor beratap dan 2 indoor. Buka sampai tengah malam, dengan beach-club restaurant.',
    courts: [
      { name: 'Court A — Ocean', type: 'outdoor', surface: 'Artificial grass', description: 'Outdoor beratap kanopi, angin laut sepoi-sepoi.', price: 280000, peak: 380000 },
      { name: 'Court B — Ocean', type: 'outdoor', surface: 'Artificial grass', description: 'Outdoor beratap kanopi, angin laut sepoi-sepoi.', price: 280000, peak: 380000 },
      { name: 'Court C — Sunset', type: 'outdoor', surface: 'Artificial grass', description: 'Paling favorit untuk main sore sambil lihat sunset.', price: 300000, peak: 420000 },
      { name: 'Court D — Indoor Pro', type: 'indoor', surface: 'Artificial grass (Mondo)', description: 'Indoor ber-AC, panoramic glass.', price: 380000, peak: 500000 },
      { name: 'Court E — Indoor Pro', type: 'indoor', surface: 'Artificial grass (Mondo)', description: 'Indoor ber-AC, panoramic glass.', price: 380000, peak: 500000 },
    ],
    facilities: [
      ['Parkir Valet', '🚗', 'Valet parking tersedia mulai pukul 16.00.'],
      ['Ruang Ganti & Shower', '🚿', 'Shower air panas, amenities lengkap.'],
      ['Sauna & Ice Bath', '🧊', 'Pemulihan otot setelah bermain (biaya terpisah).'],
      ['Pro Shop', '🛍️', 'Perlengkapan padel dan merchandise SiPadel.'],
      ['Kids Corner', '🧸', 'Area bermain anak dengan pengawasan.'],
      ['Musala', '🕌', 'Musala dengan tempat wudu.'],
      ['Wi-Fi Gratis', '📶', 'Internet cepat di seluruh area.'],
      ['Restoran', '🍽️', 'Beach club "Vibora Beach House".'],
    ],
    restaurant: {
      name: 'Vibora Beach House',
      description: 'Beach-club restaurant dengan seafood segar, mocktail, dan live music setiap Jumat malam.',
      open_hour: 10,
      close_hour: 24,
      menu: [
        ['Grilled Seafood Platter', 'Makanan Utama', 185000, 'Udang, cumi, ikan kakap bakar, sambal matah. Untuk 2 orang.', 1],
        ['Fish & Chips', 'Makanan Utama', 85000, 'Dory beer-battered, kentang, tartar sauce.', 0],
        ['Nasi Goreng Seafood', 'Makanan Utama', 72000, 'Nasi goreng udang & cumi.', 1],
        ['Poke Bowl Salmon', 'Salad & Light', 95000, 'Salmon segar, edamame, alpukat, nori.', 1],
        ['Calamari Rings', 'Snack', 55000, 'Cumi goreng tepung, saus aioli.', 0],
        ['Chicken Wings', 'Snack', 60000, 'Sayap ayam saus buffalo / honey garlic.', 0],
        ['Virgin Mojito', 'Minuman', 42000, 'Mint, jeruk nipis, soda.', 1],
        ['Fresh Young Coconut', 'Minuman', 35000, 'Kelapa muda utuh.', 0],
        ['Cold Brew', 'Minuman', 38000, 'Kopi cold brew 18 jam.', 0],
      ],
    },
    equipment: [
      ['Raket Padel Standar', 'Raket', 50000, 24, 'Raket round-shape, cocok untuk pemula.', '🏓'],
      ['Raket Padel Premium', 'Raket', 100000, 12, 'Raket carbon diamond-shape.', '🏓'],
      ['Bola Padel (1 kaleng isi 3)', 'Bola', 75000, 50, 'Bola baru, harga per kaleng.', '🎾'],
      ['Sepatu Padel', 'Sepatu', 40000, 20, 'Sepatu sol herringbone, ukuran 38–45.', '👟'],
      ['Sunglasses Sport', 'Lainnya', 25000, 10, 'Kacamata olahraga untuk lapangan outdoor.', '🕶️'],
      ['Handuk', 'Lainnya', 15000, 60, 'Handuk olahraga bersih.', '🧺'],
    ],
    coaches: [
      { name: 'Coach Kevin Wijaya', level: 'Head Coach', specialty: 'Strategi turnamen & smash', bio: 'Juara nasional padel ganda putra 2024.', exp: 7, rating: 4.9, price: 450000, days: '1,2,3,4,5,6', start: 7, end: 22, lang: 'Indonesia, English' },
      { name: 'Coach Alejandro Ruiz', level: 'Senior Coach', specialty: 'Footwork & posisi di lapangan', bio: 'Pelatih asal Argentina, berpengalaman melatih klub di Buenos Aires.', exp: 12, rating: 5.0, price: 600000, days: '1,3,5,6,0', start: 9, end: 21, lang: 'English, Español' },
      { name: 'Coach Sarah Lim', level: 'Coach', specialty: 'Kelas wanita & pemula', bio: 'Membawa banyak member wanita dari nol hingga ikut turnamen amatir.', exp: 4, rating: 4.8, price: 300000, days: '2,3,4,5,6,0', start: 6, end: 20, lang: 'Indonesia, English, Mandarin' },
    ],
  },
  {
    slug: 'dago',
    name: 'SiPadel Dago',
    city: 'Bandung',
    address: 'Jl. Ir. H. Juanda No. 210, Dago, Coblong, Kota Bandung',
    phone: '022-2500210',
    whatsapp: '6281200000003',
    open_hour: 6,
    close_hour: 22,
    color: '#b45309',
    description:
      'Bermain padel di udara sejuk Dago. 3 lapangan semi-outdoor dengan view perbukitan dan kafe bergaya industrial.',
    courts: [
      { name: 'Court Bukit 1', type: 'outdoor', surface: 'Artificial grass', description: 'Semi-outdoor dengan atap tinggi dan view perbukitan.', price: 220000, peak: 300000 },
      { name: 'Court Bukit 2', type: 'outdoor', surface: 'Artificial grass', description: 'Semi-outdoor dengan atap tinggi dan view perbukitan.', price: 220000, peak: 300000 },
      { name: 'Court Hall', type: 'indoor', surface: 'Artificial grass (Mondo)', description: 'Indoor, cocok saat musim hujan.', price: 260000, peak: 350000 },
    ],
    facilities: [
      ['Parkir', '🅿️', 'Parkir mobil 30 slot & motor.'],
      ['Ruang Ganti & Shower', '🚿', 'Shower air panas — wajib di udara Bandung!'],
      ['Loker', '🔐', 'Loker gratis selama bermain.'],
      ['Musala', '🕌', 'Musala dengan tempat wudu.'],
      ['Wi-Fi Gratis', '📶', 'Internet di area kafe dan lounge.'],
      ['Restoran', '🍽️', 'Kafe "Chiquita Café".'],
    ],
    restaurant: {
      name: 'Chiquita Café',
      description: 'Kafe bergaya industrial dengan menu Sunda modern dan kopi lokal Jawa Barat.',
      open_hour: 7,
      close_hour: 22,
      menu: [
        ['Nasi Timbel Komplit', 'Makanan Utama', 58000, 'Nasi timbel, ayam goreng, tahu, tempe, sambal, lalap.', 1],
        ['Mie Kocok Bandung', 'Makanan Utama', 45000, 'Mie kuah kaldu sapi dengan kikil.', 1],
        ['Chicken Katsu Curry', 'Makanan Utama', 62000, 'Katsu ayam, nasi, kari Jepang.', 0],
        ['Batagor', 'Snack', 35000, 'Batagor ikan tenggiri, bumbu kacang.', 1],
        ['Cireng Rujak', 'Snack', 25000, 'Cireng renyah dengan sambal rujak.', 0],
        ['Kopi Tubruk Java Preanger', 'Minuman', 25000, 'Kopi arabika lokal Jawa Barat.', 1],
        ['Bandrek Susu', 'Minuman', 22000, 'Minuman jahe hangat khas Sunda.', 0],
        ['Lemon Tea', 'Minuman', 20000, 'Teh lemon panas/dingin.', 0],
      ],
    },
    equipment: [
      ['Raket Padel Standar', 'Raket', 40000, 14, 'Raket round-shape, cocok untuk pemula.', '🏓'],
      ['Raket Padel Premium', 'Raket', 80000, 6, 'Raket carbon diamond-shape.', '🏓'],
      ['Bola Padel (1 kaleng isi 3)', 'Bola', 70000, 30, 'Bola baru, harga per kaleng.', '🎾'],
      ['Sepatu Padel', 'Sepatu', 35000, 10, 'Sepatu sol herringbone, ukuran 38–45.', '👟'],
      ['Handuk', 'Lainnya', 12000, 30, 'Handuk olahraga bersih.', '🧺'],
    ],
    coaches: [
      { name: 'Coach Fajar Nugraha', level: 'Head Coach', specialty: 'Teknik volley & lob', bio: 'Pelopor komunitas padel Bandung, bersertifikat FIP Level 1.', exp: 5, rating: 4.8, price: 300000, days: '1,2,3,4,5,6', start: 7, end: 21, lang: 'Indonesia, Sunda' },
      { name: 'Coach Nadia Putri', level: 'Coach', specialty: 'Kelas pemula & private lesson', bio: 'Mantan atlet squash, kuat di permainan dinding.', exp: 3, rating: 4.7, price: 220000, days: '2,3,4,5,6,0', start: 8, end: 20, lang: 'Indonesia, English' },
    ],
  },
];

function seed(db) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM branches').get().n;
  if (count > 0) return false;

  const insBranch = db.prepare(`INSERT INTO branches
    (slug, name, city, address, phone, whatsapp, open_hour, close_hour, description, color)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const insCourt = db.prepare(`INSERT INTO courts
    (branch_id, name, type, surface, description, price_per_hour, peak_price_per_hour) VALUES (?,?,?,?,?,?,?)`);
  const insFac = db.prepare('INSERT INTO facilities (branch_id, name, icon, description) VALUES (?,?,?,?)');
  const insResto = db.prepare(`INSERT INTO restaurants (branch_id, name, description, open_hour, close_hour)
    VALUES (?,?,?,?,?)`);
  const insMenu = db.prepare(`INSERT INTO menu_items (restaurant_id, name, category, price, description, is_recommended)
    VALUES (?,?,?,?,?,?)`);
  const insEq = db.prepare(`INSERT INTO equipment (branch_id, name, category, price_per_session, stock, description, icon)
    VALUES (?,?,?,?,?,?,?)`);
  const insCoach = db.prepare(`INSERT INTO coaches
    (branch_id, name, level, specialty, bio, experience_years, rating, price_per_hour, work_days, work_start, work_end, languages)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);

  db.exec('BEGIN');
  try {
    for (const b of BRANCHES) {
      const branchId = Number(insBranch.run(b.slug, b.name, b.city, b.address, b.phone, b.whatsapp,
        b.open_hour, b.close_hour, b.description, b.color).lastInsertRowid);
      for (const c of b.courts) insCourt.run(branchId, c.name, c.type, c.surface, c.description, c.price, c.peak);
      for (const f of b.facilities) insFac.run(branchId, ...f);
      const r = b.restaurant;
      const restoId = Number(insResto.run(branchId, r.name, r.description, r.open_hour, r.close_hour).lastInsertRowid);
      for (const m of r.menu) insMenu.run(restoId, ...m);
      for (const e of b.equipment) insEq.run(branchId, ...e);
      for (const c of b.coaches) {
        insCoach.run(branchId, c.name, c.level, c.specialty, c.bio, c.exp, c.rating, c.price,
          c.days, c.start, c.end, c.lang);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return true;
}

module.exports = { seed, BRANCHES };
