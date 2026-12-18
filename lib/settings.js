'use strict';
// Editable test settings (rates, deposit, hold length). Stored in the data file and
// editable from /test-tools. The server always prices from these - never from the browser.

const DEFAULTS = {
  rates: { one: 150000, two: 170000 }, // NGN per night (test rates from Basil's brief)
  depositNgn: 50000,                   // TEST refundable deposit, shown separately. Set 0 to switch off.
  holdSeconds: 1800,                   // checkout hold: 30 minutes while the guest pays
  minNights: 2,
  maxNights: 30,
  maxAdults: { one: 2, two: 4 },       // adults = 16 and over
  maxChildren: 5,                      // children = under 16; same limit for both options
  adultAge: 16,
  currency: 'NGN',
};

function getSettings(stored) {
  const s = stored || {};
  return {
    ...DEFAULTS,
    ...s,
    rates: { ...DEFAULTS.rates, ...(s.rates || {}) },
    maxAdults: { ...DEFAULTS.maxAdults, ...(s.maxAdults || {}) },
  };
}

function intInRange(v, min, max, label) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${label} must be a whole number between ${min} and ${max}`);
  }
  return n;
}

// Validates a partial update; returns the patch to merge into stored settings.
function sanitizePatch(p) {
  const out = {};
  if (p.rateOne !== undefined) out.rates = { ...(out.rates || {}), one: intInRange(p.rateOne, 1000, 10000000, 'One-bedroom rate') };
  if (p.rateTwo !== undefined) out.rates = { ...(out.rates || {}), two: intInRange(p.rateTwo, 1000, 10000000, 'Two-bedroom rate') };
  if (p.depositNgn !== undefined) out.depositNgn = intInRange(p.depositNgn, 0, 5000000, 'Deposit');
  if (p.holdSeconds !== undefined) out.holdSeconds = intInRange(p.holdSeconds, 10, 3600, 'Hold length (seconds)');
  return out;
}

function mergePatch(stored, patch) {
  const next = { ...(stored || {}), ...patch };
  if (patch.rates) next.rates = { ...((stored || {}).rates || {}), ...patch.rates };
  return next;
}

module.exports = { DEFAULTS, getSettings, sanitizePatch, mergePatch };
