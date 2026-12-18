'use strict';
// Core booking logic: availability, pricing, holds, expiry, payment verification.
//
// Key rules (from the brief):
//  * One- and two-bedroom options are the SAME apartment: a hold or booking on either blocks both.
//  * Two-night minimum, enforced here on the server (the page only mirrors it).
//  * Price is always computed here from the editable test settings.
//  * Availability is re-checked and the nights are held in one synchronous step, immediately
//    before the Paystack payment is started.
//  * A booking is confirmed ONLY after the server verifies the payment reference, amount and currency
//    with Paystack. Payment notifications (webhook / redirect) are idempotent.

const crypto = require('crypto');
const { addDays, diffDays, isValidDate, nightsBetween, todayInLagos, firstOfMonth } = require('./dates');
const { getSettings } = require('./settings');
const { verifyWebhookSignature } = require('./paystack');
const emails = require('./emails');

const ROOMS = { one: 'One-bedroom', two: 'Two-bedroom' };

class BookingError extends Error {
  constructor(code, message, { status = 400, details } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

// Sample availability for the prototype: nights blocked by "other channels", relative to today.
// [startOffsetDays, lengthInNights]. Offsets 28 is left free on purpose: a single free night
// between two blocks, which the two-night minimum makes unbookable (shown as "too short").
const SAMPLE_BLOCKS = [[4, 3], [12, 2], [19, 1], [24, 4], [29, 3], [40, 2], [52, 4], [60, 1], [66, 7], [90, 5], [120, 3]];

function sampleBlockedNights(today) {
  const set = new Set();
  for (const [start, len] of SAMPLE_BLOCKS) for (let i = 0; i < len; i++) set.add(addDays(today, start + i));
  return set;
}

class BookingService {
  constructor({ store, paystack, mailer, appsheet, clock, baseUrl, guestServicesEmail, logger }) {
    this.store = store;
    this.paystack = paystack;
    this.mailer = mailer;
    this.appsheet = appsheet;
    this.clock = clock || (() => Date.now());
    this.baseUrl = baseUrl;
    this.guestServicesEmail = guestServicesEmail || 'guest-services@swan-test.invalid';
    this.logger = logger || { log() {}, error() {} };
    this.inflight = new Map();
  }

  now() { return this.clock(); }
  today() { return todayInLagos(this.now()); }
  settings() { return getSettings(this.store.state.settings); }
  get bookings() { return this.store.state.bookings; }

  event(b, type, detail) {
    (b.events = b.events || []).push({ at: new Date(this.now()).toISOString(), type, detail: detail || '' });
  }

  // ---- holds expire -------------------------------------------------------------------------
  sweepExpired() {
    let changed = false;
    for (const b of Object.values(this.bookings)) {
      if (b.status === 'held' && b.expiresAt <= this.now()) {
        b.status = 'expired';
        this.event(b, 'hold_expired', 'Unpaid hold expired; nights released');
        changed = true;
      }
    }
    if (changed) this.store.save();
    return changed;
  }

  // ---- availability ---------------------------------------------------------------------------
  // Map of night -> reason it is unavailable ('blocked' | 'booked' | 'held').
  blockedMap() {
    this.sweepExpired();
    const m = new Map();
    for (const d of sampleBlockedNights(this.today())) m.set(d, 'blocked');
    for (const b of Object.values(this.bookings)) {
      if (b.status !== 'confirmed' && b.status !== 'held') continue;
      for (const n of b.nights) {
        if (b.status === 'confirmed' || !m.has(n)) m.set(n, b.status === 'confirmed' ? 'booked' : 'held');
      }
    }
    return m;
  }

  availability(days = 400) {
    const today = this.today();
    const from = firstOfMonth(today);
    const blocked = this.blockedMap();
    const { minNights } = this.settings();
    const horizon = days + 60; // look past the window so the last run is not mistaken for a short gap
    const list = [];
    for (let i = 0; i < horizon; i++) {
      const date = addDays(from, i);
      const past = date < today;
      list.push({ date, free: !past && !blocked.has(date), reason: past ? 'past' : (blocked.get(date) || null) });
    }
    // Free runs shorter than the minimum stay can never be booked.
    for (let i = 0; i < list.length;) {
      if (!list[i].free) { i++; continue; }
      let j = i;
      while (j < list.length && list[j].free) j++;
      if (j - i < minNights && j < list.length) for (let k = i; k < j; k++) list[k].reason = 'min_stay';
      i = j;
    }
    return {
      today, from, minNights,
      nights: list.slice(0, days).map((x) => ({ date: x.date, available: x.free && x.reason !== 'min_stay', reason: x.reason })),
    };
  }

  // ---- validation + pricing ---------------------------------------------------------------------
  validateStay({ room, adults, children, checkIn, checkOut }, { allowPast = false } = {}) {
    const s = this.settings();
    const errors = [];
    if (!ROOMS[room]) errors.push({ code: 'room', message: 'Choose the one- or two-bedroom option.' });
    // Adults (16 and over) and children (under 16) are counted separately.
    const a = adults === null || adults === undefined || adults === '' ? NaN : Number(adults);
    const c = children === null || children === undefined || children === '' ? 0 : Number(children);
    if (ROOMS[room]) {
      if (!Number.isInteger(a) || a < 1) errors.push({ code: 'adults', message: `Enter the number of adults (${s.adultAge} and over). At least 1 adult is required.` });
      else if (a > s.maxAdults[room]) errors.push({ code: 'adults', message: `The ${ROOMS[room].toLowerCase()} option allows up to ${s.maxAdults[room]} adults (${s.adultAge} and over).` });
    }
    if (!Number.isInteger(c) || c < 0) errors.push({ code: 'children', message: `Enter a valid number of children (under ${s.adultAge}).` });
    else if (c > s.maxChildren) errors.push({ code: 'children', message: `Up to ${s.maxChildren} children (under ${s.adultAge}) can stay with either option.` });
    let nights = [];
    let unavailable = [];
    if (!isValidDate(checkIn) || !isValidDate(checkOut)) {
      errors.push({ code: 'dates', message: 'Choose check-in and check-out dates.' });
    } else if (checkOut <= checkIn) {
      errors.push({ code: 'dates', message: 'Check-out must be after check-in.' });
    } else {
      const count = diffDays(checkIn, checkOut);
      if (!allowPast && checkIn < this.today()) errors.push({ code: 'past', message: 'Check-in cannot be in the past.' });
      if (count < s.minNights) errors.push({ code: 'min_stay', message: `Minimum stay is ${s.minNights} nights.` });
      else if (count > s.maxNights) errors.push({ code: 'max_stay', message: `Maximum stay online is ${s.maxNights} nights.` });
      else {
        nights = nightsBetween(checkIn, checkOut);
        const blocked = this.blockedMap();
        unavailable = nights.filter((n) => blocked.has(n)).map((n) => ({ date: n, reason: blocked.get(n) }));
        if (unavailable.length) errors.push({ code: 'unavailable', message: 'Some of those nights are not available.' });
      }
    }
    return { errors, nights, unavailable, adults: a, children: c };
  }

  priceStay(room, nights) {
    const s = this.settings();
    const nightlyRate = s.rates[room];
    const subtotal = nightlyRate * nights.length;
    const total = subtotal + s.depositNgn;
    return {
      currency: s.currency, room, nightlyRate,
      nights: nights.map((date) => ({ date, rate: nightlyRate })),
      nightCount: nights.length, subtotal, deposit: s.depositNgn, total, totalKobo: total * 100,
    };
  }

  quote(input) {
    const v = this.validateStay(input);
    return { ok: v.errors.length === 0, errors: v.errors, unavailable: v.unavailable, pricing: v.errors.length ? null : this.priceStay(input.room, v.nights) };
  }

  // ---- hold + start payment ---------------------------------------------------------------------
  validateGuest(g = {}) {
    const name = String(g.name || '').trim();
    const email = String(g.email || '').trim();
    const phone = String(g.phone || '').trim();
    const errors = [];
    if (name.length < 2 || name.length > 100) errors.push({ code: 'name', message: 'Enter your full name.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) errors.push({ code: 'email', message: 'Enter a valid email address.' });
    if (!/^[+\d][\d\s()-]{6,19}$/.test(phone)) errors.push({ code: 'phone', message: 'Enter a valid phone number.' });
    return { errors, guest: { name, email, phone } };
  }

  // Synchronous on purpose: re-check availability and take the hold with no await in between,
  // so two guests can never both hold the same night.
  createHold(input) {
    const gv = this.validateGuest(input.guest);
    if (gv.errors.length) throw new BookingError('invalid_guest', gv.errors[0].message, { status: 422, details: gv.errors });
    const v = this.validateStay(input);
    if (v.errors.length) {
      const taken = v.errors.some((e) => e.code === 'unavailable');
      throw new BookingError(taken ? 'unavailable' : 'invalid_stay', v.errors[0].message, { status: taken ? 409 : 422, details: { errors: v.errors, unavailable: v.unavailable } });
    }
    const pricing = this.priceStay(input.room, v.nights);
    const id = crypto.randomBytes(6).toString('hex').toUpperCase();
    const b = {
      id, status: 'held', room: input.room, adults: v.adults, children: v.children, guests: v.adults + v.children,
      checkIn: input.checkIn, checkOut: input.checkOut, nights: v.nights,
      guest: gv.guest, pricing,
      createdAt: new Date(this.now()).toISOString(),
      expiresAt: this.now() + this.settings().holdSeconds * 1000,
      payments: [], events: [], paymentMode: this.paystack.mode === 'mock' ? 'Paystack TEST (local simulator)' : 'Paystack TEST',
    };
    this.event(b, 'hold_created', `Availability re-checked; ${v.nights.length} night(s) held on the shared apartment`);
    this.bookings[id] = b;
    this.store.save();
    return b;
  }

  async beginPayment(bookingId) {
    this.sweepExpired();
    const b = this.bookings[bookingId];
    if (!b || b.status !== 'held') throw new BookingError('hold_not_active', 'This hold is no longer active. Please choose your dates again.', { status: 409 });
    const reference = `SLH-${b.id}-${b.payments.length + 1}`;
    const out = await this.paystack.initializeTransaction({
      email: b.guest.email, amountKobo: b.pricing.totalKobo, reference, currency: b.pricing.currency,
      callbackUrl: `${this.baseUrl}/booking?reference=${encodeURIComponent(reference)}`,
      metadata: { booking_id: b.id, room: b.room, check_in: b.checkIn, check_out: b.checkOut, test_prototype: true },
    });
    b.payments.push({ reference, status: 'initialized', amountKobo: b.pricing.totalKobo, createdAt: new Date(this.now()).toISOString() });
    this.store.state.refs[reference] = b.id;
    this.event(b, 'payment_started', reference);
    this.store.save();
    return { reference, authorizationUrl: out.authorizationUrl };
  }

  async startCheckout(input) {
    const b = this.createHold(input);
    try {
      const pay = await this.beginPayment(b.id);
      return { bookingId: b.id, expiresAt: new Date(b.expiresAt).toISOString(), ...pay };
    } catch (e) {
      b.status = 'cancelled';
      this.event(b, 'hold_released', 'Payment could not be started: ' + e.message);
      this.store.save();
      this.logger.error('payment init failed', e.message);
      throw new BookingError('payment_init_failed', 'We could not start the payment. Your nights were released - please try again.', { status: 502 });
    }
  }

  async retryPayment(reference) {
    const id = this.store.state.refs[reference];
    if (!id) throw new BookingError('not_found', 'Booking not found', { status: 404 });
    return this.beginPayment(id);
  }

  // ---- verification (callback + webhook both land here) ---------------------------------------------
  processPayment(reference, source) {
    if (this.inflight.has(reference)) return this.inflight.get(reference);
    const p = this._process(reference, source).finally(() => this.inflight.delete(reference));
    this.inflight.set(reference, p);
    return p;
  }

  async _process(reference, source) {
    const id = this.store.state.refs[reference];
    if (!id) return { result: 'unknown_reference' };
    const b = this.bookings[id];
    const attempt = b.payments.find((x) => x.reference === reference);
    this.sweepExpired();

    if (b.status === 'confirmed' && b.confirmedReference === reference) {
      this.event(b, 'notification_ignored', `${source}: already confirmed, no duplicate booking created`);
      this.store.save();
      return { result: 'already_confirmed', booking: b };
    }

    let v;
    try {
      v = await this.paystack.verifyTransaction(reference);
    } catch (e) {
      this.event(b, 'verify_error', e.message);
      this.store.save();
      throw new BookingError('verify_failed', 'Could not reach Paystack to verify the payment. Please retry shortly.', { status: 502 });
    }

    const d = (v && v.status && v.data) || null;
    if (!d || d.status !== 'success') {
      if (attempt && attempt.status === 'initialized' && d && d.status === 'failed') attempt.status = 'failed';
      this.event(b, 'payment_not_successful', `${source}: Paystack status ${d ? d.status : 'unknown'}`);
      this.store.save();
      return { result: 'not_paid', paystackStatus: d ? d.status : 'unknown', booking: b };
    }

    // Paid according to Paystack. Check it is the right payment for this booking.
    const problems = [];
    if (d.reference !== reference) problems.push('reference mismatch');
    if (d.amount !== attempt.amountKobo) problems.push(`amount mismatch (expected ${attempt.amountKobo} kobo, Paystack says ${d.amount})`);
    if (d.currency !== b.pricing.currency) problems.push(`currency mismatch (expected ${b.pricing.currency}, Paystack says ${d.currency})`);
    if (problems.length) {
      attempt.status = 'rejected';
      attempt.note = problems.join('; ');
      this.event(b, 'payment_rejected', attempt.note);
      this.store.save();
      this.alert(b, 'Payment did not match the booking', `Reference ${reference}: ${attempt.note}. The booking was NOT confirmed.`);
      return { result: 'mismatch', booking: b };
    }

    attempt.status = 'success';
    attempt.verifiedAt = new Date(this.now()).toISOString();

    if (b.status === 'confirmed') { // already confirmed by a different attempt -> this is a second payment
      attempt.status = 'duplicate_success';
      this.event(b, 'duplicate_payment', reference);
      this.store.save();
      this.alert(b, 'Duplicate payment received', `Booking already confirmed under ${b.confirmedReference}. A second successful payment ${reference} needs a refund.`);
      return { result: 'duplicate_payment', booking: b };
    }

    this.sweepExpired();
    if (b.status === 'held') return this.confirm(b, reference, source, 'verified');

    // Hold had expired (or was released) before the payment landed. Recover if the nights are still free.
    const re = this.validateStay(b, { allowPast: true });
    if (re.errors.length === 0) {
      this.event(b, 'late_payment_recovered', 'Payment arrived after the hold expired; nights were still free');
      return this.confirm(b, reference, source, 'late');
    }
    b.status = 'needs_refund';
    this.event(b, 'needs_refund', 'Payment arrived after the hold expired and the nights were taken');
    this.store.save();
    this.alert(b, 'Refund needed: paid after hold expired', `Reference ${reference} was paid after the hold expired and the nights are no longer free. Refund the guest.`);
    return { result: 'needs_refund', booking: b };
  }

  async confirm(b, reference, source, how) {
    b.status = 'confirmed';
    b.confirmedAt = new Date(this.now()).toISOString();
    b.confirmedReference = reference;
    this.event(b, 'booking_confirmed', `${source}: payment verified (reference, amount, currency) [${how}]`);
    this.store.save();
    await this.afterConfirm(b);
    return { result: 'confirmed', booking: b };
  }

  async afterConfirm(b) {
    if (b.sideEffectsStarted) return; // guard: emails / AppSheet preview only ever happen once
    b.sideEffectsStarted = true;
    this.store.save();
    const attemptSend = async (label, msg) => {
      try { await this.mailer.send(msg); this.event(b, label, `to ${msg.to}`); }
      catch (e) { this.event(b, label + '_failed', e.message); this.logger.error(label, e.message); }
    };
    await attemptSend('guest_email_sent', emails.guestConfirmation(b));
    await attemptSend('guest_services_alert_sent', emails.guestServicesAlert(b, this.guestServicesEmail));
    try { this.appsheet.record(b); this.event(b, 'appsheet_preview_built', 'Dry run only; AppSheet not contacted'); }
    catch (e) { this.event(b, 'appsheet_preview_failed', e.message); }
    this.store.save();
  }

  alert(b, headline, detail) {
    this.mailer.send(emails.guestServicesIssue(b, this.guestServicesEmail, headline, detail)).catch((e) => this.logger.error('alert failed', e.message));
  }

  // ---- webhook --------------------------------------------------------------------------------------
  async handleWebhook(rawBody, signature) {
    if (!verifyWebhookSignature(rawBody, signature, this.paystack.secretKey)) {
      return { status: 401, body: { ok: false, error: 'invalid signature' } };
    }
    let evt;
    try { evt = JSON.parse(rawBody.toString('utf8')); } catch { return { status: 400, body: { ok: false, error: 'bad json' } }; }
    if (!evt || evt.event !== 'charge.success' || !evt.data || typeof evt.data.reference !== 'string') {
      return { status: 200, body: { ok: true, ignored: true } };
    }
    try {
      const r = await this.processPayment(evt.data.reference, 'webhook');
      return { status: 200, body: { ok: true, result: r.result } };
    } catch (e) {
      return { status: 500, body: { ok: false, error: 'temporary failure, please retry' } }; // Paystack will retry
    }
  }

  // ---- read model for the browser ----------------------------------------------------------------------
  publicBooking(reference) {
    this.sweepExpired();
    const id = this.store.state.refs[reference];
    if (!id) return null;
    const b = this.bookings[id];
    const [local, domain] = b.guest.email.split('@');
    return {
      id: b.id, status: b.status, room: b.room, roomLabel: ROOMS[b.room], adults: b.adults, children: b.children,
      checkIn: b.checkIn, checkOut: b.checkOut, pricing: b.pricing,
      guestName: b.guest.name, emailMasked: `${local[0]}***@${domain}`,
      paymentReference: b.confirmedReference || reference, currentReference: reference,
      confirmedAt: b.confirmedAt || null,
      expiresAt: new Date(b.expiresAt).toISOString(),
      secondsLeft: b.status === 'held' ? Math.max(0, Math.ceil((b.expiresAt - this.now()) / 1000)) : 0,
      testMode: true,
    };
  }
}

module.exports = { BookingService, BookingError, ROOMS, sampleBlockedNights };
