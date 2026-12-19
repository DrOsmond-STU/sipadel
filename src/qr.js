'use strict';
const qrcode = require('qrcode-generator');

/** Kode QR sebagai SVG (skala bebas) — dipakai untuk QRIS dan e-tiket. */
function qrSvg(text, { margin = 2 } = {}) {
  const qr = qrcode(0, 'M');
  qr.addData(String(text));
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin, scalable: true, title: 'Kode QR' })
    .replace('<svg ', '<svg role="img" ');
}

module.exports = { qrSvg };
