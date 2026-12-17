'use strict';
// All stay dates are plain "YYYY-MM-DD" strings in Africa/Lagos local time (no DST, UTC+1).

const RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(s) {
  if (typeof s !== 'string' || !RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function diffDays(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

// Nights of a stay: check-in night up to, but not including, the check-out date.
function nightsBetween(checkIn, checkOut) {
  const out = [];
  for (let d = checkIn; d < checkOut; d = addDays(d, 1)) out.push(d);
  return out;
}

function todayInLagos(ms = Date.now()) {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
}

function firstOfMonth(s) {
  return s.slice(0, 8) + '01';
}

module.exports = { isValidDate, addDays, diffDays, nightsBetween, todayInLagos, firstOfMonth };
