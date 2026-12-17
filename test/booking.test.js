'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { Store } = require('../lib/store');
const { MockPaystack, PaystackTestClient, signBody } = require('../lib/paystack');
const { OutboxMailer } = require('../lib/emails');
const { AppSheetRecorder } = require('../lib/appsheet');
const { BookingService } = require('../lib/booking');
const { createApp } = require('../server');

// "Today" in the tests is 2026-12-17 (Lagos). Sample blocked nights: Dec 21-23, Dec 29-30, Jan 10-13, Jan 15-17 ...
// Jan 14 is a single free night between two blocks.
function setup() {
  const store = new Store(null);
  let t = Date.parse('2026-12-17T12:00:00+01:00');
  const paystack = new MockPaystack({ store, baseUrl: 'http://test.local' });
  const mailer = new OutboxMailer(store);
  const service = new BookingService({ store, paystack, mailer, appsheet: new AppSheetRecorder(store, {}), clock: () => t, baseUrl: 'http://test.local' });
  return { store, service, paystack, advance: (s) => { t += s * 1000; } };
}
const guest = { name: 'Test Guest', email: 'guest@example.test', phone: '+2348000000000' };
const stay = (o = {}) => ({ room: 'one', guests: 2, checkIn: '2026-12-18', checkOut: '2026-12-20', guest, ...o });

test('two-night minimum is enforced on the server', () => {
  const { service } = setup();
  const q = service.quote(stay({ checkOut: '2026-12-19' }));
  assert.equal(q.ok, false);
  assert.equal(q.errors[0].code, 'min_stay');
  assert.throws(() => service.createHold(stay({ checkOut: '2026-12-19' })), /Minimum stay is 2 nights/);
});

test('unavailable sample nights are listed and cannot be booked', () => {
  const { service } = setup();
  const q = service.quote(stay({ checkIn: '2026-12-20', checkOut: '2026-12-22' })); // night of 21st blocked
  assert.equal(q.ok, false);
  assert.deepEqual(q.unavailable.map((u) => u.date), ['2026-12-21']);
  assert.throws(() => service.createHold(stay({ checkIn: '2026-12-20', checkOut: '2026-12-22' })), (e) => e.status === 409);
});

test('a single free night between two blocks is shown as too short and cannot be booked', () => {
  const { service } = setup();
  const a = service.availability();
  const jan14 = a.nights.find((n) => n.date === '2027-01-14');
  assert.equal(jan14.available, false);
  assert.equal(jan14.reason, 'min_stay');
  assert.equal(service.quote(stay({ checkIn: '2027-01-14', checkOut: '2027-01-16' })).ok, false);
});

test('past dates and over-capacity guest counts are rejected', () => {
  const { service } = setup();
  assert.equal(service.quote(stay({ checkIn: '2026-12-10', checkOut: '2026-12-12' })).ok, false);
  assert.equal(service.quote(stay({ guests: 3 })).errors[0].code, 'guests'); // one-bedroom sleeps 2
  assert.equal(service.quote(stay({ room: 'two', guests: 4 })).ok, true);
});

test('prices come from the editable test rates, deposit shown separately', () => {
  const { service, store } = setup();
  let q = service.quote(stay({ checkOut: '2026-12-21' })); // 3 nights
  assert.equal(q.pricing.nightlyRate, 150000);
  assert.equal(q.pricing.subtotal, 450000);
  assert.equal(q.pricing.deposit, 50000);
  assert.equal(q.pricing.total, 500000);
  assert.equal(q.pricing.totalKobo, 50000000);
  q = service.quote(stay({ room: 'two', checkOut: '2026-12-20' }));
  assert.equal(q.pricing.subtotal, 340000);
  store.state.settings = { rates: { one: 200000 }, depositNgn: 0 };
  q = service.quote(stay());
  assert.equal(q.pricing.total, 400000);
});

test('a hold on one option blocks BOTH options (shared apartment)', async () => {
  const { service } = setup();
  await service.startCheckout(stay({ room: 'one' }));
  for (const room of ['one', 'two']) {
    const q = service.quote(stay({ room, guests: 2 }));
    assert.equal(q.ok, false, room);
    assert.equal(q.unavailable[0].reason, 'held');
  }
  // overlap by one night is also blocked; the hold's check-out day is free for the next guest
  assert.equal(service.quote(stay({ room: 'two', checkIn: '2026-12-19', checkOut: '2026-12-21' })).ok, false);
  assert.equal(service.quote(stay({ room: 'two', checkIn: '2026-12-20', checkOut: '2026-12-22' })).ok, false); // 21st is a sample block
  assert.equal(service.quote(stay({ room: 'two', checkIn: '2026-12-16', checkOut: '2026-12-18' })).ok, false); // past
});

test('two guests cannot both hold the same night', async () => {
  const { service } = setup();
  const results = await Promise.allSettled([service.startCheckout(stay({ room: 'one' })), service.startCheckout(stay({ room: 'two', guests: 3 }))]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter((r) => r.status === 'rejected')[0].reason.status, 409);
});

test('unpaid holds expire and release the nights', async () => {
  const { service, advance } = setup();
  const out = await service.startCheckout(stay());
  assert.equal(service.quote(stay()).ok, false);
  advance(599);
  assert.equal(service.quote(stay()).ok, false);
  advance(2);
  assert.equal(service.quote(stay()).ok, true);
  assert.equal(service.publicBooking(out.reference).status, 'expired');
});

test('verified payment confirms once; nights become unavailable; test emails + AppSheet preview created', async () => {
  const { service, store, paystack } = setup();
  const out = await service.startCheckout(stay({ room: 'two', guests: 3 }));
  assert.equal(store.state.outbox.length, 0);

  let r = await service.processPayment(out.reference, 'callback'); // not paid yet
  assert.equal(r.result, 'not_paid');
  assert.equal(service.publicBooking(out.reference).status, 'held');
  assert.equal(store.state.outbox.length, 0);

  paystack.markPaid(out.reference);
  r = await service.processPayment(out.reference, 'callback');
  assert.equal(r.result, 'confirmed');
  assert.equal(service.publicBooking(out.reference).status, 'confirmed');
  assert.equal(service.quote(stay({ room: 'one' })).ok, false); // other option blocked too

  const box = store.state.outbox;
  assert.equal(box.length, 2);
  const guestMail = box.find((m) => m.kind === 'guest-confirmation');
  const alertMail = box.find((m) => m.kind === 'guest-services-alert');
  assert.equal(guestMail.to, guest.email);
  assert.notEqual(alertMail.to, guest.email);
  assert.match(alertMail.to, /guest-services/);
  assert.equal(store.state.appsheet.length, 1);
  assert.equal(store.state.appsheet[0].dryRun, true);
  assert.equal(store.state.appsheet[0].wouldSend.body.Rows[0].TotalPaid, 340000 + 50000);
});

test('duplicate payment notifications (webhook x3 + callback, all at once and later) never create duplicates', async () => {
  const { service, store, paystack } = setup();
  const out = await service.startCheckout(stay());
  paystack.markPaid(out.reference);
  const w = paystack.buildWebhook(out.reference);
  await Promise.all([
    service.handleWebhook(w.raw, w.signature), service.handleWebhook(w.raw, w.signature), service.handleWebhook(w.raw, w.signature),
    service.processPayment(out.reference, 'callback'),
  ]);
  await service.handleWebhook(w.raw, w.signature);
  await service.processPayment(out.reference, 'callback');
  assert.equal(Object.keys(store.state.bookings).length, 1);
  assert.equal(Object.values(store.state.bookings)[0].status, 'confirmed');
  assert.equal(store.state.outbox.length, 2, 'emails sent exactly once');
  assert.equal(store.state.appsheet.length, 1);
});

test('payment with the wrong amount is rejected, booking stays unconfirmed, Guest Services alerted', async () => {
  const { service, store, paystack } = setup();
  const out = await service.startCheckout(stay());
  paystack.markPaid(out.reference, { amount: 100 }); // 1 naira
  const r = await service.processPayment(out.reference, 'callback');
  assert.equal(r.result, 'mismatch');
  assert.notEqual(service.publicBooking(out.reference).status, 'confirmed');
  await new Promise((res) => setImmediate(res));
  assert.equal(store.state.outbox.filter((m) => m.kind === 'guest-confirmation').length, 0);
  assert.equal(store.state.outbox.filter((m) => m.kind === 'guest-services-issue').length, 1);
});

test('payment in the wrong currency is rejected', async () => {
  const { service, paystack } = setup();
  const out = await service.startCheckout(stay());
  paystack.markPaid(out.reference, { currency: 'USD' });
  assert.equal((await service.processPayment(out.reference, 'webhook')).result, 'mismatch');
  assert.equal(service.publicBooking(out.reference).status, 'held');
});

test('webhook with a bad or missing signature is refused and confirms nothing', async () => {
  const { service, paystack } = setup();
  const out = await service.startCheckout(stay());
  paystack.markPaid(out.reference);
  const w = paystack.buildWebhook(out.reference);
  assert.equal((await service.handleWebhook(w.raw, 'deadbeef')).status, 401);
  assert.equal((await service.handleWebhook(w.raw, undefined)).status, 401);
  assert.equal((await service.handleWebhook(w.raw, signBody(w.raw, 'sk_test_some_other_key'))).status, 401);
  assert.equal(service.publicBooking(out.reference).status, 'held');
  assert.equal((await service.handleWebhook(w.raw, w.signature)).status, 200);
  assert.equal(service.publicBooking(out.reference).status, 'confirmed');
});

test('a forged "paid" webhook for an unpaid reference does not confirm (we verify with Paystack)', async () => {
  const { service, paystack } = setup();
  const out = await service.startCheckout(stay());
  const forged = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference: out.reference, amount: 50000000, currency: 'NGN', status: 'success' } }));
  const res = await service.handleWebhook(forged, signBody(forged, paystack.secretKey)); // even correctly signed
  assert.equal(res.status, 200);
  assert.equal(service.publicBooking(out.reference).status, 'held');
});

test('late payment after expiry: recovered if nights still free, refund flagged if taken', async () => {
  // recovered
  let s = setup();
  let a = await s.service.startCheckout(stay());
  s.advance(700);
  s.service.sweepExpired();
  s.paystack.markPaid(a.reference);
  assert.equal((await s.service.processPayment(a.reference, 'webhook')).result, 'confirmed');

  // taken by someone else
  s = setup();
  a = await s.service.startCheckout(stay());
  s.advance(700);
  const other = await s.service.startCheckout(stay({ room: 'two', guests: 2, guest: { ...guest, email: 'other@example.test' } }));
  s.paystack.markPaid(other.reference);
  await s.service.processPayment(other.reference, 'webhook');
  s.paystack.markPaid(a.reference);
  const late = await s.service.processPayment(a.reference, 'webhook');
  assert.equal(late.result, 'needs_refund');
  assert.equal(s.service.publicBooking(a.reference).status, 'needs_refund');
  assert.equal(Object.values(s.store.state.bookings).filter((b) => b.status === 'confirmed').length, 1);
});

test('retrying payment on an active hold makes a new reference; a second successful payment is flagged as duplicate', async () => {
  const { service, paystack, store } = setup();
  const first = await service.startCheckout(stay());
  const second = await service.retryPayment(first.reference);
  assert.notEqual(first.reference, second.reference);
  paystack.markPaid(second.reference);
  assert.equal((await service.processPayment(second.reference, 'callback')).result, 'confirmed');
  paystack.markPaid(first.reference);
  assert.equal((await service.processPayment(first.reference, 'webhook')).result, 'duplicate_payment');
  assert.equal(Object.values(store.state.bookings).filter((b) => b.status === 'confirmed').length, 1);
});

test('live Paystack keys are refused; test client sends the right requests', async () => {
  assert.throws(() => new PaystackTestClient({ secretKey: 'sk_live_abc123' }), /TEST secret key/);
  assert.throws(() => new PaystackTestClient({ secretKey: '' }), /TEST secret key/);
  assert.throws(() => createApp({ env: { PAYSTACK_SECRET_KEY: 'sk_live_abc123' }, dataFile: null, quiet: true }), /TEST secret key/);

  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ status: true, data: { authorization_url: 'https://checkout.paystack.com/x', access_code: 'x' } }) }; };
  const c = new PaystackTestClient({ secretKey: 'sk_test_abc123', fetchImpl });
  const out = await c.initializeTransaction({ email: 'a@b.co', amountKobo: 30000000, reference: 'R1', currency: 'NGN', callbackUrl: 'https://x/booking?reference=R1', metadata: {} });
  assert.equal(out.authorizationUrl, 'https://checkout.paystack.com/x');
  assert.equal(calls[0].url, 'https://api.paystack.co/transaction/initialize');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk_test_abc123');
  assert.equal(JSON.parse(calls[0].init.body).amount, 30000000);
  await c.verifyTransaction('a b');
  assert.equal(calls[1].url, 'https://api.paystack.co/transaction/verify/a%20b');
});

test('Paystack failing to start releases the hold immediately', async () => {
  const { service, paystack } = setup();
  paystack.initializeTransaction = async () => { throw new Error('boom'); };
  await assert.rejects(service.startCheckout(stay()), (e) => e.code === 'payment_init_failed');
  assert.equal(service.quote(stay()).ok, true);
});

test('end to end over HTTP with the simulator', async () => {
  const app = createApp({ port: 0, baseUrl: 'http://test.local', dataFile: null, quiet: true, env: { PAYSTACK_SECRET_KEY: '' } });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const j = async (p, body) => { const r = await fetch(base + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined); return { status: r.status, body: await r.json() }; };
    const a = await j('/api/availability');
    assert.equal(a.status, 200);
    const free = a.body.nights.filter((n) => n.available).slice(0, 2);
    const checkIn = free[0].date;
    const checkOut = (() => { const d = new Date(checkIn + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 2); return d.toISOString().slice(0, 10); })();
    const bad = await j('/api/checkout', { room: 'one', guests: 9, checkIn, checkOut, guest });
    assert.equal(bad.status, 422);
    const out = await j('/api/checkout', { room: 'one', guests: 2, checkIn, checkOut, guest });
    assert.equal(out.status, 201);
    assert.match(out.body.authorizationUrl, /mock-paystack\/checkout/);
    const form = new URLSearchParams({ reference: out.body.reference, action: 'success_dup' });
    const pay = await fetch(base + '/mock-paystack/action', { method: 'POST', body: form, redirect: 'manual' });
    assert.equal(pay.status, 303);
    const v = await j('/api/payments/verify', { reference: out.body.reference });
    assert.equal(v.body.result, 'already_confirmed');
    assert.equal(v.body.booking.status, 'confirmed');
    assert.equal(app.store.state.outbox.length, 2);
    const raw = Buffer.from('{"event":"charge.success","data":{"reference":"' + out.body.reference + '"}}');
    const forged = await fetch(base + '/api/paystack/webhook', { method: 'POST', body: raw, headers: { 'x-paystack-signature': 'abc' } });
    assert.equal(forged.status, 401);
    const clash = await j('/api/checkout', { room: 'two', guests: 2, checkIn, checkOut, guest });
    assert.equal(clash.status, 409);
    assert.equal((await fetch(base + '/../server.js')).status, 404);
    assert.equal((await fetch(base + '/%2e%2e/server.js')).status, 404);
  } finally { app.server.close(); }
});
