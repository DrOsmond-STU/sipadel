'use strict';
/** Helper waktu. Semua jadwal memakai zona waktu operasional (default Asia/Jakarta). */

const TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Jakarta';

function nowParts(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TIMEZONE,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

function isValidDate(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const d = new Date(`${str}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str;
}

/** 0 = Minggu ... 6 = Sabtu */
function dayOfWeek(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function diffDays(a, b) {
  return Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
}

/** Jumlah jam dari "sekarang" sampai (date, hour). Negatif berarti sudah lewat. */
function hoursUntil(dateStr, hour, now = new Date()) {
  const n = nowParts(now);
  return diffDays(n.date, dateStr) * 24 + hour - (n.hour + n.minute / 60);
}

module.exports = { TIMEZONE, nowParts, isValidDate, dayOfWeek, addDays, diffDays, hoursUntil };
