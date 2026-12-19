'use strict';
/**
 * Akuntansi sederhana (buku besar per cabang) untuk laporan keuangan SiPadel.
 *
 * - Jurnal otomatis dibentuk dari transaksi yang sudah dibayar (basis kas):
 *     booking lapangan/pelatih/alat, pesanan F&B, titipan (bayar setelah pesanan hangus), refund.
 * - Jurnal manual untuk beban operasional, aset, modal, dll.
 * - Setiap jurnal milik satu cabang → laporan per cabang; konsolidasi = penjumlahan semua cabang
 *   (tidak ada transaksi antar-cabang, jadi tidak perlu eliminasi).
 */
const { transaction } = require('./db');
const { AppError } = require('./errors');
const { isValidDate } = require('./time');

const ACCOUNTS = [
  // [kode, nama, tipe, subtipe, kas?]
  ['1-1100', 'Kas Tunai', 'asset', 'current', 1],
  ['1-1200', 'Bank & Payment Gateway', 'asset', 'current', 1],
  ['1-1300', 'Persediaan F&B', 'asset', 'current', 0],
  ['1-1400', 'Piutang & Uang Muka', 'asset', 'current', 0],
  ['1-2100', 'Bangunan & Lapangan', 'asset', 'fixed', 0],
  ['1-2200', 'Peralatan & Raket Sewa', 'asset', 'fixed', 0],
  ['1-2900', 'Akumulasi Penyusutan', 'contra_asset', 'fixed', 0],
  ['2-1100', 'Hutang Usaha', 'liability', 'current', 0],
  ['2-1200', 'Hutang Pajak Restoran (PB1)', 'liability', 'current', 0],
  ['2-1300', 'Titipan Pelanggan (perlu refund)', 'liability', 'current', 0],
  ['2-1400', 'Hutang Gaji & Bagi Hasil Pelatih', 'liability', 'current', 0],
  ['3-1000', 'Modal Disetor', 'equity', null, 0],
  ['3-2000', 'Laba Ditahan', 'equity', null, 0],
  ['3-3000', 'Prive / Dividen', 'equity', null, 0],
  ['4-1100', 'Pendapatan Sewa Lapangan', 'revenue', 'operating', 0],
  ['4-1200', 'Pendapatan Jasa Pelatih', 'revenue', 'operating', 0],
  ['4-1300', 'Pendapatan Sewa Peralatan', 'revenue', 'operating', 0],
  ['4-2100', 'Pendapatan F&B', 'revenue', 'operating', 0],
  ['4-2200', 'Pendapatan Service Charge', 'revenue', 'operating', 0],
  ['4-8000', 'Pendapatan Lain-lain', 'revenue', 'other', 0],
  ['4-9000', 'Refund & Retur Penjualan', 'contra_revenue', 'operating', 0],
  ['5-1100', 'HPP F&B', 'cogs', null, 0],
  ['5-1200', 'Bagi Hasil Pelatih', 'cogs', null, 0],
  ['6-1100', 'Beban Gaji & Tunjangan', 'expense', 'operating', 0],
  ['6-1200', 'Beban Listrik, Air & Internet', 'expense', 'operating', 0],
  ['6-1300', 'Beban Sewa Tempat', 'expense', 'operating', 0],
  ['6-1400', 'Beban Pemeliharaan Lapangan', 'expense', 'operating', 0],
  ['6-1500', 'Beban Penyusutan', 'expense', 'operating', 0],
  ['6-1600', 'Beban Pemasaran', 'expense', 'operating', 0],
  ['6-1700', 'Biaya Payment Gateway & Bank', 'expense', 'operating', 0],
  ['6-1900', 'Beban Lain-lain', 'expense', 'other', 0],
];

const CASH_METHODS = new Set(['kasir', 'cash', 'tunai']);
const DEBIT_NORMAL = new Set(['asset', 'contra_revenue', 'cogs', 'expense']);

function cashAccount(method) {
  return CASH_METHODS.has(String(method || '').toLowerCase()) ? '1-1100' : '1-1200';
}

function createAccounting(db) {
  const insAcc = db.prepare('INSERT OR IGNORE INTO accounts (code, name, type, subtype, is_cash, sort) VALUES (?,?,?,?,?,?)');
  ACCOUNTS.forEach(([code, name, type, subtype, cash], i) => insAcc.run(code, name, type, subtype, cash, i));

  const accounts = () => db.prepare('SELECT * FROM accounts ORDER BY sort, code').all();
  const accMap = () => new Map(accounts().map((a) => [a.code, a]));

  const insEntry = db.prepare(`INSERT INTO journal_entries (branch_id, date, source_type, source_id, ref, memo, created_by)
    VALUES (?,?,?,?,?,?,?)`);
  const insLine = db.prepare('INSERT INTO journal_lines (entry_id, account_code, debit, credit) VALUES (?,?,?,?)');

  function post({ branchId, date, sourceType, sourceId = null, ref = null, memo = null, userId = null, lines }) {
    const clean = lines.filter((l) => (l.debit || 0) > 0 || (l.credit || 0) > 0);
    const d = clean.reduce((s, l) => s + (l.debit || 0), 0);
    const c = clean.reduce((s, l) => s + (l.credit || 0), 0);
    if (!clean.length || d !== c) throw new AppError(400, 'Jurnal tidak seimbang', [`Debit ${d} ≠ kredit ${c}`]);
    const id = Number(insEntry.run(branchId, date, sourceType, sourceId, ref, memo, userId).lastInsertRowid);
    for (const l of clean) insLine.run(id, l.account, l.debit || 0, l.credit || 0);
    return id;
  }

  const WIB = "date(%s, '+7 hours')";
  const wib = (col) => WIB.replace('%s', col);

  /** Bentuk jurnal untuk transaksi lunas/refund yang belum dijurnal. Idempoten. */
  function sync() {
    let n = 0;
    transaction(db, () => {
      const bookings = db.prepare(`SELECT b.*, ${wib('b.paid_at')} AS jdate FROM bookings b
        WHERE b.paid_at IS NOT NULL AND b.total_amount > 0
          AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.source_type = 'booking' AND j.source_id = b.id)`).all();
      for (const b of bookings) {
        post({
          branchId: b.branch_id, date: b.jdate, sourceType: 'booking', sourceId: b.id, ref: b.code,
          memo: `Penjualan booking ${b.code}`,
          lines: [
            { account: cashAccount(b.payment_method), debit: b.total_amount },
            { account: '4-1100', credit: b.court_amount },
            { account: '4-1200', credit: b.coach_amount },
            { account: '4-1300', credit: b.equipment_amount },
            // Selisih (data lama tanpa rincian) masuk pendapatan lapangan.
            { account: '4-1100', credit: b.total_amount - b.court_amount - b.coach_amount - b.equipment_amount },
          ],
        });
        n += 1;
      }
      const fnbRows = db.prepare(`SELECT o.*, ${wib('o.paid_at')} AS jdate FROM fnb_orders o
        WHERE o.payment_status = 'paid' AND o.paid_at IS NOT NULL AND o.total > 0
          AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.source_type = 'fnb' AND j.source_id = o.id)`).all();
      for (const o of fnbRows) {
        post({
          branchId: o.branch_id, date: o.jdate, sourceType: 'fnb', sourceId: o.id, ref: o.code,
          memo: `Penjualan F&B ${o.code}`,
          lines: [
            { account: cashAccount(o.payment_method), debit: o.total },
            { account: '4-2100', credit: o.subtotal },
            { account: '4-2200', credit: o.service_charge },
            { account: '2-1200', credit: o.tax },
          ],
        });
        n += 1;
      }
      // Uang masuk untuk pesanan yang sudah hangus/batal → titipan (kewajiban refund), bukan pendapatan.
      const deposits = db.prepare(`SELECT p.*, o.code AS order_code, ${wib('p.paid_at')} AS jdate,
          (SELECT branch_id FROM bookings WHERE order_id = o.id ORDER BY id LIMIT 1) AS branch_id
        FROM payments p JOIN orders o ON o.id = p.ref_id
        WHERE p.ref_type = 'order' AND p.status = 'paid' AND o.status IN ('expired','cancelled') AND p.paid_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.source_type = 'deposit' AND j.source_id = p.id)`).all();
      for (const p of deposits) {
        if (!p.branch_id) continue;
        post({
          branchId: p.branch_id, date: p.jdate, sourceType: 'deposit', sourceId: p.id, ref: p.order_code,
          memo: `Titipan: pembayaran ${p.order_code} setelah pesanan hangus`,
          lines: [{ account: cashAccount(p.method), debit: p.amount }, { account: '2-1300', credit: p.amount }],
        });
        n += 1;
      }
      const refunds = db.prepare(`SELECT r.*, ${wib('r.created_at')} AS jdate FROM refunds r
        WHERE NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.source_type = 'refund' AND j.source_id = r.id)`).all();
      for (const r of refunds) {
        post({
          branchId: r.branch_id, date: r.jdate, sourceType: 'refund', sourceId: r.id, ref: r.ref_code,
          memo: `Refund ${r.ref_code}${r.note ? ` — ${r.note}` : ''}`,
          lines: [
            { account: r.ref_type === 'order' ? '2-1300' : '4-9000', debit: r.amount },
            { account: cashAccount(r.method), credit: r.amount },
          ],
        });
        n += 1;
      }
    });
    return n;
  }

  // ------------------------------------------------------------ saldo
  /** Saldo (debit − kredit) per akun per cabang dalam rentang tanggal. */
  function balances({ from = null, to = null, branchIds }) {
    const where = ['1=1'];
    const params = [];
    if (from) { where.push('j.date >= ?'); params.push(from); }
    if (to) { where.push('j.date <= ?'); params.push(to); }
    if (branchIds && branchIds.length) where.push(`j.branch_id IN (${branchIds.map(Number).join(',')})`);
    return db.prepare(`SELECT j.branch_id, l.account_code, SUM(l.debit) AS debit, SUM(l.credit) AS credit
      FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id
      WHERE ${where.join(' AND ')} GROUP BY j.branch_id, l.account_code`).all(...params);
  }

  /** Nilai akun dengan tanda "normal": aset/beban = D−K, kewajiban/ekuitas/pendapatan = K−D. */
  function signed(type, debit, credit) {
    return DEBIT_NORMAL.has(type) ? debit - credit : credit - debit;
  }

  function matrix(rows, branchIds) {
    const m = new Map(); // code -> {branchId: {debit, credit}}
    for (const r of rows) {
      if (!m.has(r.account_code)) m.set(r.account_code, {});
      m.get(r.account_code)[r.branch_id] = { debit: r.debit, credit: r.credit };
    }
    const get = (code, bid) => (m.get(code) || {})[bid] || { debit: 0, credit: 0 };
    const sum = (code, bids = branchIds) => bids.reduce((a, b) => {
      const v = get(code, b);
      return { debit: a.debit + v.debit, credit: a.credit + v.credit };
    }, { debit: 0, credit: 0 });
    return { get, sum, has: (code) => m.has(code) };
  }

  function lineFor(acc, mx, branchIds) {
    const values = {};
    for (const b of branchIds) { const v = mx.get(acc.code, b); values[b] = signed(acc.type, v.debit, v.credit); }
    const t = mx.sum(acc.code);
    return { code: acc.code, name: acc.name, type: acc.type, values, total: signed(acc.type, t.debit, t.credit) };
  }

  function sumLines(lines, branchIds, sign = 1) {
    const values = {};
    for (const b of branchIds) values[b] = lines.reduce((s, l) => s + l.values[b] * sign, 0);
    return { values, total: lines.reduce((s, l) => s + l.total * sign, 0) };
  }
  function combine(parts, branchIds) {
    const values = {};
    for (const b of branchIds) values[b] = parts.reduce((s, [p, sign]) => s + p.values[b] * sign, 0);
    return { values, total: parts.reduce((s, [p, sign]) => s + p.total * sign, 0) };
  }

  // ---------------------------------------------------------- laba rugi
  function profitLoss({ from, to, branchIds }) {
    const accs = accounts();
    const mx = matrix(balances({ from, to, branchIds }), branchIds);
    const pick = (fn) => accs.filter(fn).map((a) => lineFor(a, mx, branchIds));
    const revenue = pick((a) => a.type === 'revenue' && a.subtype === 'operating');
    const contra = pick((a) => a.type === 'contra_revenue');
    const cogs = pick((a) => a.type === 'cogs');
    const opex = pick((a) => a.type === 'expense' && a.subtype === 'operating');
    const otherInc = pick((a) => a.type === 'revenue' && a.subtype === 'other');
    const otherExp = pick((a) => a.type === 'expense' && a.subtype === 'other');
    const grossRevenue = sumLines(revenue, branchIds);
    const contraT = sumLines(contra, branchIds);
    const netRevenue = combine([[grossRevenue, 1], [contraT, -1]], branchIds);
    const cogsT = sumLines(cogs, branchIds);
    const grossProfit = combine([[netRevenue, 1], [cogsT, -1]], branchIds);
    const opexT = sumLines(opex, branchIds);
    const operating = combine([[grossProfit, 1], [opexT, -1]], branchIds);
    const otherIncT = sumLines(otherInc, branchIds);
    const otherExpT = sumLines(otherExp, branchIds);
    const netIncome = combine([[operating, 1], [otherIncT, 1], [otherExpT, -1]], branchIds);
    return {
      from, to,
      sections: [
        { key: 'revenue', title: 'Pendapatan usaha', lines: revenue, total: grossRevenue },
        { key: 'contra', title: 'Dikurangi: refund & retur', lines: contra, total: contraT },
        { key: 'net_revenue', title: 'Pendapatan bersih', subtotal: netRevenue },
        { key: 'cogs', title: 'Harga pokok penjualan', lines: cogs, total: cogsT },
        { key: 'gross', title: 'Laba kotor', subtotal: grossProfit },
        { key: 'opex', title: 'Beban operasional', lines: opex, total: opexT },
        { key: 'operating', title: 'Laba usaha', subtotal: operating },
        { key: 'other_income', title: 'Pendapatan lain-lain', lines: otherInc, total: otherIncT },
        { key: 'other_expense', title: 'Beban lain-lain', lines: otherExp, total: otherExpT },
        { key: 'net', title: 'Laba (rugi) bersih', subtotal: netIncome, grand: true },
      ],
      net_income: netIncome,
    };
  }

  function netIncomeBetween(from, to, branchIds) {
    return profitLoss({ from, to, branchIds }).net_income;
  }

  // -------------------------------------------------------------- neraca
  function balanceSheet({ asOf, branchIds }) {
    const accs = accounts();
    const mx = matrix(balances({ to: asOf, branchIds }), branchIds);
    const pick = (fn) => accs.filter(fn).map((a) => lineFor(a, mx, branchIds)).filter((l) => mx.has(l.code) || l.type !== 'contra_asset');
    const current = pick((a) => a.type === 'asset' && a.subtype === 'current');
    const fixed = accs.filter((a) => a.subtype === 'fixed').map((a) => {
      const l = lineFor(a, mx, branchIds);
      if (a.type === 'contra_asset') { // tampil negatif di sisi aset
        for (const b of branchIds) l.values[b] = -l.values[b];
        l.total = -l.total;
      }
      return l;
    });
    const liabilities = pick((a) => a.type === 'liability');
    const equityAcc = pick((a) => a.type === 'equity');
    const yearStart = `${asOf.slice(0, 4)}-01-01`;
    const prior = netIncomeBetween(null, prevDay(yearStart), branchIds);
    const current_ = netIncomeBetween(yearStart, asOf, branchIds);
    const equityLines = [
      ...equityAcc.map((l) => {
        if (l.code !== '3-2000') return l;
        const values = {};
        for (const b of branchIds) values[b] = l.values[b] + prior.values[b];
        return { ...l, name: 'Laba ditahan (s.d. tahun lalu)', values, total: l.total + prior.total };
      }),
      { code: '3-9000', name: `Laba tahun berjalan (${asOf.slice(0, 4)})`, type: 'equity', ...current_ },
    ];
    const currentT = sumLines(current, branchIds);
    const fixedT = sumLines(fixed, branchIds);
    const assets = combine([[currentT, 1], [fixedT, 1]], branchIds);
    const liabT = sumLines(liabilities, branchIds);
    const eqT = sumLines(equityLines, branchIds);
    const le = combine([[liabT, 1], [eqT, 1]], branchIds);
    const balanced = branchIds.every((b) => assets.values[b] === le.values[b]) && assets.total === le.total;
    return {
      as_of: asOf,
      assets: [
        { title: 'Aset lancar', lines: current, total: currentT },
        { title: 'Aset tetap', lines: fixed, total: fixedT },
      ],
      total_assets: assets,
      liabilities: { title: 'Kewajiban', lines: liabilities, total: liabT },
      equity: { title: 'Ekuitas', lines: equityLines, total: eqT },
      total_liabilities_equity: le,
      balanced,
    };
  }

  // ------------------------------------------------------------ arus kas
  function cashFlow({ from, to, branchIds }) {
    const accs = accMap();
    const cashCodes = [...accs.values()].filter((a) => a.is_cash).map((a) => a.code);
    const inList = cashCodes.map((c) => `'${c}'`).join(',');
    const bfilter = `j.branch_id IN (${branchIds.map(Number).join(',')})`;
    const opening = {};
    const closing = {};
    for (const b of branchIds) {
      opening[b] = db.prepare(`SELECT COALESCE(SUM(l.debit - l.credit),0) v FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id
        WHERE l.account_code IN (${inList}) AND j.branch_id = ? AND j.date < ?`).get(b, from).v;
      closing[b] = db.prepare(`SELECT COALESCE(SUM(l.debit - l.credit),0) v FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id
        WHERE l.account_code IN (${inList}) AND j.branch_id = ? AND j.date <= ?`).get(b, to).v;
    }
    const entries = db.prepare(`SELECT j.id, j.branch_id, j.source_type FROM journal_entries j
      WHERE ${bfilter} AND j.date >= ? AND j.date <= ?`).all(from, to);
    const lines = db.prepare(`SELECT l.* FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id
      WHERE ${bfilter} AND j.date >= ? AND j.date <= ?`).all(from, to);
    const byEntry = new Map();
    for (const l of lines) { if (!byEntry.has(l.entry_id)) byEntry.set(l.entry_id, []); byEntry.get(l.entry_id).push(l); }
    const CATS = [
      ['op_customers', 'operating', 'Penerimaan dari pelanggan (lapangan, pelatih, alat, F&B)'],
      ['op_deposit', 'operating', 'Titipan pelanggan diterima'],
      ['op_refund', 'operating', 'Pengembalian dana ke pelanggan'],
      ['op_suppliers', 'operating', 'Pembayaran beban, gaji & pemasok'],
      ['op_other', 'operating', 'Penerimaan/pengeluaran operasional lain'],
      ['inv_fixed', 'investing', 'Pembelian/penjualan aset tetap'],
      ['fin_equity', 'financing', 'Setoran modal / prive'],
      ['fin_debt', 'financing', 'Pinjaman & kewajiban jangka panjang'],
    ];
    const vals = Object.fromEntries(CATS.map(([k]) => [k, Object.fromEntries(branchIds.map((b) => [b, 0]))]));
    for (const e of entries) {
      const ls = byEntry.get(e.id) || [];
      const cash = ls.filter((l) => accs.get(l.account_code)?.is_cash).reduce((s, l) => s + l.debit - l.credit, 0);
      if (!cash) continue;
      const others = ls.filter((l) => !accs.get(l.account_code)?.is_cash).map((l) => accs.get(l.account_code));
      let cat = 'op_other';
      if (e.source_type === 'booking' || e.source_type === 'fnb') cat = 'op_customers';
      else if (e.source_type === 'deposit') cat = 'op_deposit';
      else if (e.source_type === 'refund') cat = 'op_refund';
      else if (others.some((a) => a && a.subtype === 'fixed')) cat = 'inv_fixed';
      else if (others.some((a) => a && a.type === 'equity')) cat = 'fin_equity';
      else if (others.some((a) => a && (a.type === 'expense' || a.type === 'cogs' || a.type === 'liability' || a.code === '1-1300'))) cat = 'op_suppliers';
      vals[cat][e.branch_id] += cash;
    }
    const row = (k) => {
      const [, group, label] = CATS.find((c) => c[0] === k);
      return { key: k, group, label, values: vals[k], total: branchIds.reduce((s, b) => s + vals[k][b], 0) };
    };
    const groups = ['operating', 'investing', 'financing'].map((g) => {
      const rows = CATS.filter((c) => c[1] === g).map((c) => row(c[0]));
      const values = Object.fromEntries(branchIds.map((b) => [b, rows.reduce((s, r) => s + r.values[b], 0)]));
      return { key: g, title: { operating: 'Arus kas dari aktivitas operasi', investing: 'Arus kas dari aktivitas investasi', financing: 'Arus kas dari aktivitas pendanaan' }[g], rows, total: { values, total: branchIds.reduce((s, b) => s + values[b], 0) } };
    });
    const net = Object.fromEntries(branchIds.map((b) => [b, groups.reduce((s, g) => s + g.total.values[b], 0)]));
    const sumObj = (o) => branchIds.reduce((s, b) => s + o[b], 0);
    return {
      from, to, groups,
      net_change: { values: net, total: sumObj(net) },
      opening: { values: opening, total: sumObj(opening) },
      closing: { values: closing, total: sumObj(closing) },
      reconciled: branchIds.every((b) => opening[b] + net[b] === closing[b]),
    };
  }

  // -------------------------------------------------------- neraca saldo
  function trialBalance({ from = null, to, branchIds }) {
    const accs = accounts();
    const rows = balances({ from, to, branchIds });
    const out = accs.map((a) => {
      const r = rows.filter((x) => x.account_code === a.code);
      const debit = r.reduce((s, x) => s + x.debit, 0);
      const credit = r.reduce((s, x) => s + x.credit, 0);
      const bal = debit - credit;
      return { code: a.code, name: a.name, type: a.type, debit, credit, balance_debit: bal > 0 ? bal : 0, balance_credit: bal < 0 ? -bal : 0 };
    }).filter((x) => x.debit || x.credit);
    const tot = (k) => out.reduce((s, x) => s + x[k], 0);
    return { from, to, rows: out, totals: { debit: tot('debit'), credit: tot('credit'), balance_debit: tot('balance_debit'), balance_credit: tot('balance_credit') } };
  }

  // --------------------------------------------------------------- jurnal
  function listJournals({ from, to, branchIds, source, limit = 300 }) {
    const where = [`j.branch_id IN (${branchIds.map(Number).join(',')})`];
    const params = [];
    if (from) { where.push('j.date >= ?'); params.push(from); }
    if (to) { where.push('j.date <= ?'); params.push(to); }
    if (source) { where.push('j.source_type = ?'); params.push(source); }
    const entries = db.prepare(`SELECT j.*, br.name AS branch_name, u.name AS created_by_name FROM journal_entries j
      JOIN branches br ON br.id = j.branch_id LEFT JOIN staff_users u ON u.id = j.created_by
      WHERE ${where.join(' AND ')} ORDER BY j.date DESC, j.id DESC LIMIT ${Math.min(Number(limit) || 300, 1000)}`).all(...params);
    if (!entries.length) return [];
    const lines = db.prepare(`SELECT l.*, a.name AS account_name FROM journal_lines l JOIN accounts a ON a.code = l.account_code
      WHERE l.entry_id IN (${entries.map((e) => e.id).join(',')}) ORDER BY l.id`).all();
    return entries.map((e) => ({ ...e, lines: lines.filter((l) => l.entry_id === e.id) }));
  }

  function createManualJournal({ branchId, date, memo, lines, userId }) {
    if (!isValidDate(date)) throw new AppError(400, 'Tanggal jurnal tidak valid');
    const map = accMap();
    const errors = [];
    const clean = (Array.isArray(lines) ? lines : []).map((l) => ({
      account: String(l.account || l.account_code || ''), debit: Math.round(Number(l.debit) || 0), credit: Math.round(Number(l.credit) || 0),
    })).filter((l) => l.debit || l.credit);
    if (clean.length < 2) errors.push('Jurnal minimal dua baris (debit & kredit)');
    for (const l of clean) {
      if (!map.has(l.account)) errors.push(`Akun ${l.account || '(kosong)'} tidak dikenal`);
      if (l.debit < 0 || l.credit < 0) errors.push('Nilai tidak boleh negatif');
      if (l.debit && l.credit) errors.push('Satu baris hanya boleh berisi debit atau kredit');
      if (l.debit > 1e12 || l.credit > 1e12) errors.push('Nilai terlalu besar');
    }
    const d = clean.reduce((s, l) => s + l.debit, 0);
    const c = clean.reduce((s, l) => s + l.credit, 0);
    if (d !== c) errors.push(`Total debit (${d.toLocaleString('id-ID')}) harus sama dengan total kredit (${c.toLocaleString('id-ID')})`);
    if (!String(memo || '').trim()) errors.push('Keterangan jurnal wajib diisi');
    if (errors.length) throw new AppError(400, 'Jurnal tidak valid', [...new Set(errors)]);
    return transaction(db, () => post({
      branchId, date, sourceType: 'manual', memo: String(memo).trim().slice(0, 200), userId, lines: clean,
    }));
  }

  function deleteManualJournal(id) {
    const e = db.prepare('SELECT * FROM journal_entries WHERE id = ?').get(Number(id));
    if (!e) throw new AppError(404, 'Jurnal tidak ditemukan');
    if (!['manual', 'opening', 'demo'].includes(e.source_type)) {
      throw new AppError(409, 'Jurnal otomatis tidak bisa dihapus. Koreksi lewat refund atau jurnal manual pembalik.');
    }
    db.prepare('DELETE FROM journal_entries WHERE id = ?').run(e.id);
    return e;
  }

  // ------------------------------------------------------- data contoh
  /** Saldo awal & beban contoh supaya laporan demo tidak kosong. Hanya sekali. */
  function seedDemoBooks(today) {
    if (db.prepare("SELECT value FROM settings WHERE key = 'demo_books'").get()) return false;
    const branches = db.prepare('SELECT * FROM branches ORDER BY id').all();
    if (!branches.length) return false;
    const y = today.slice(0, 4);
    const ym = today.slice(0, 7);
    const months = [shiftMonth(ym, -2), shiftMonth(ym, -1), ym];
    transaction(db, () => {
      branches.forEach((b, i) => {
        const k = 1 + i * 0.15;
        const r = (n) => Math.round((n * k) / 1000) * 1000;
        post({
          branchId: b.id, date: `${y}-01-01`, sourceType: 'opening', memo: 'Saldo awal tahun (data contoh)',
          lines: [
            { account: '1-1100', debit: r(25000000) },
            { account: '1-1200', debit: r(180000000) },
            { account: '1-1300', debit: r(15000000) },
            { account: '1-2100', debit: r(1800000000) },
            { account: '1-2200', debit: r(120000000) },
            { account: '1-2900', credit: r(240000000) },
            { account: '2-1100', credit: r(35000000) },
            { account: '3-1000', credit: r(1600000000) },
            { account: '3-2000', credit: r(1800000000) + r(25000000) + r(180000000) + r(15000000) + r(120000000) - r(240000000) - r(35000000) - r(1600000000) },
          ],
        });
        months.forEach((m, mi) => {
          const isCurrent = m === ym;
          const end = isCurrent ? today : lastDay(m);
          const courts = db.prepare('SELECT COUNT(*) n FROM courts WHERE branch_id = ?').get(b.id).n;
          if (!isCurrent) {
            // Ringkasan penjualan bulan lalu (sistem ini baru dipakai bulan ini).
            const court = r(courts * 52000000 * (0.9 + mi * 0.06));
            const coach = r(courts * 6500000);
            const equip = r(courts * 2400000);
            const food = r(38000000);
            const svc = Math.round(food * 0.05);
            const tax = Math.round((food + svc) * 0.1);
            post({
              branchId: b.id, date: end, sourceType: 'demo', memo: `Ringkasan penjualan ${m} (data contoh)`,
              lines: [
                { account: '1-1200', debit: court + coach + equip + food + svc + tax - r(900000) },
                { account: '1-1100', debit: r(900000) },
                { account: '4-1100', credit: court }, { account: '4-1200', credit: coach }, { account: '4-1300', credit: equip },
                { account: '4-2100', credit: food }, { account: '4-2200', credit: svc }, { account: '2-1200', credit: tax },
              ],
            });
            post({ branchId: b.id, date: `${m}-10`, sourceType: 'demo', memo: `Setor PB1 ${shiftMonth(m, -1)} (data contoh)`,
              lines: [{ account: '2-1200', debit: r(3800000) }, { account: '1-1200', credit: r(3800000) }] });
            post({ branchId: b.id, date: `${m}-20`, sourceType: 'demo', memo: `Bagi hasil pelatih ${m} (data contoh)`,
              lines: [{ account: '5-1200', debit: Math.round(coach * 0.6) }, { account: '1-1200', credit: Math.round(coach * 0.6) }] });
          }
          const exp = [
            ['6-1100', 62000000, 'Gaji & tunjangan staf'],
            ['6-1300', 45000000, 'Sewa tempat'],
            ['6-1200', 14500000, 'Listrik, air & internet'],
            ['6-1400', 6000000, 'Pemeliharaan lapangan & kaca'],
            ['6-1600', 4500000, 'Iklan media sosial'],
            ['6-1700', 1200000, 'Biaya payment gateway'],
          ];
          for (const [acc, amt, label] of exp) {
            const day = acc === '6-1100' ? '25' : '05';
            const date = `${m}-${day}`;
            if (date > today) continue;
            post({ branchId: b.id, date, sourceType: 'demo', memo: `${label} ${m} (data contoh)`,
              lines: [{ account: acc, debit: r(amt) }, { account: acc === '6-1700' ? '1-1200' : '1-1200', credit: r(amt) }] });
          }
          if (`${m}-28` <= today || !isCurrent) {
            post({ branchId: b.id, date: isCurrent ? today : end, sourceType: 'demo', memo: `Penyusutan ${m} (data contoh)`,
              lines: [{ account: '6-1500', debit: r(17500000) }, { account: '1-2900', credit: r(17500000) }] });
          }
          if (date05(m) <= today) {
            post({ branchId: b.id, date: date05(m), sourceType: 'demo', memo: `Pembelian bahan F&B ${m} (data contoh)`,
              lines: [{ account: '1-1300', debit: r(14000000) }, { account: '1-1200', credit: r(14000000) }] });
          }
          // HPP bulan berjalan dicatat saat stock opname akhir bulan (lewat jurnal manual).
          if (!isCurrent) {
            post({ branchId: b.id, date: end, sourceType: 'demo', memo: `HPP F&B ${m} (data contoh)`,
              lines: [{ account: '5-1100', debit: r(13300000) }, { account: '1-1300', credit: r(13300000) }] });
          }
        });
      });
      db.prepare("INSERT INTO settings (key, value) VALUES ('demo_books', ?)").run(today);
    });
    return true;
  }

  return {
    ACCOUNTS, accounts, sync, profitLoss, balanceSheet, cashFlow, trialBalance,
    listJournals, createManualJournal, deleteManualJournal, seedDemoBooks, cashAccount, post,
  };
}

function date05(m) { return `${m}-05`; }
function prevDay(d) { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); }
function shiftMonth(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
function lastDay(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

module.exports = { createAccounting, ACCOUNTS, cashAccount };
