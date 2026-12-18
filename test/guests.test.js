'use strict';
// Basil's update: adults (16+) and children (under 16) counted separately; limits enforced on the server;
// both counts carried through; "same apartment" wording removed from the guest-facing pages while the
// blocking rule keeps working behind the scenes; 30-minute checkout hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { Store } = require('../lib/store');
const { MockPaystack } = require('../lib/paystack');
const { OutboxMailer } = require('../lib/emails');
const { AppSheetRecorder } = require('../lib/appsheet');
const { BookingService } = require('../lib/booking');

const NOW = Date.parse('2026-12-17T12:00:00+01:00'); // "today" = 2026-12-17 (Lagos)
function setup() {
  const store = new Store(null);
  let t = NOW;
  const paystack = new MockPaystack({ store, baseUrl: 'http://test.local' });
  const service = new BookingService({ store, paystack, mailer: new OutboxMailer(store), appsheet: new AppSheetRecorder(store, {}), clock: () => t, baseUrl: 'http://test.local' });
  return { store, service, paystack, advance: (s) => { t += s * 1000; } };
}
const guest = { name: 'Test Guest', email: 'guest@example.test', phone: '+2348000000000' };
// Dec 24-25 nights are free in the sample data
const stay = (o = {}) => ({ room: 'one', adults: 2, children: 0, checkIn: '2026-12-24', checkOut: '2026-12-26', guest, ...o });

test('adult limits: 2 for the one-bedroom, 4 for the two-bedroom, at least 1 adult', () => {
  const { service } = setup();
  const cases = [
    ['one', 1, true], ['one', 2, true], ['one', 3, false], ['one', 4, false],
    ['two', 1, true], ['two', 4, true], ['two', 5, false], ['two', 0, false],
    ['one', 0, false],
  ];
  for (const [room, adults, ok] of cases) {
    const q = service.quote(stay({ room, adults }));
    assert.equal(q.ok, ok, `${room} with ${adults} adults`);
    if (!ok) {
      assert.equal(q.errors[0].code, 'adults');
      assert.match(q.errors[0].message, /adult/i);
    }
  }
  assert.match(service.quote(stay({ room: 'one', adults: 3 })).errors[0].message, /up to 2 adults \(16 and over\)/);
  assert.match(service.quote(stay({ room: 'two', adults: 5 })).errors[0].message, /up to 4 adults \(16 and over\)/);
});

test('children: up to 5 with either option, counted separately from adults', () => {
  const { service } = setup();
  for (const room of ['one', 'two']) {
    for (let c = 0; c <= 5; c++) assert.equal(service.quote(stay({ room, adults: 1, children: c })).ok, true, `${room} with ${c} children`);
    const over = service.quote(stay({ room, adults: 1, children: 6 }));
    assert.equal(over.ok, false, `${room} with 6 children`);
    assert.equal(over.errors[0].code, 'children');
    assert.match(over.errors[0].message, /Up to 5 children \(under 16\)/);
  }
  // children never use up the adult allowance, and never excuse too many adults
  assert.equal(service.quote(stay({ room: 'one', adults: 2, children: 5 })).ok, true);
  assert.equal(service.quote(stay({ room: 'two', adults: 4, children: 5 })).ok, true);
  assert.equal(service.quote(stay({ room: 'one', adults: 3, children: 0 })).ok, false);
  assert.equal(service.quote(stay({ room: 'one', adults: 2, children: 6 })).ok, false);
});

test('bad guest numbers are rejected (fractions, negatives, text, missing adults)', () => {
  const { service } = setup();
  for (const adults of [1.5, -1, 'abc', null, undefined, '']) assert.equal(service.quote(stay({ adults })).ok, false, `adults=${String(adults)}`);
  for (const children of [-1, 1.5, 'x']) assert.equal(service.quote(stay({ children })).ok, false, `children=${String(children)}`);
  assert.equal(service.quote(stay({ children: undefined })).ok, true); // omitted children = 0
});

test('limits are enforced again at checkout (server side), not just in the form', async () => {
  const { service, store } = setup();
  const bad = [stay({ room: 'one', adults: 3 }), stay({ room: 'two', adults: 5 }), stay({ room: 'one', children: 6 }), stay({ room: 'two', children: 9 }), stay({ adults: 0 })];
  for (const input of bad) {
    await assert.rejects(service.startCheckout(input), (e) => e.status === 422 && e.code === 'invalid_stay');
  }
  assert.equal(Object.keys(store.state.bookings).length, 0, 'no hold may be created for invalid guest counts');
  // the edge cases that ARE allowed go through
  await service.startCheckout(stay({ room: 'two', adults: 4, children: 5, checkIn: '2026-12-24', checkOut: '2026-12-26' }));
  assert.equal(Object.keys(store.state.bookings).length, 1);
});

test('both counts are carried through to the confirmation, Guest Services alert and AppSheet preview', async () => {
  const { service, store, paystack } = setup();
  const out = await service.startCheckout(stay({ room: 'two', adults: 3, children: 2 }));
  paystack.markPaid(out.reference);
  assert.equal((await service.processPayment(out.reference, 'callback')).result, 'confirmed');

  const pub = service.publicBooking(out.reference);
  assert.equal(pub.adults, 3);
  assert.equal(pub.children, 2);

  const guestMail = store.state.outbox.find((m) => m.kind === 'guest-confirmation');
  const alertMail = store.state.outbox.find((m) => m.kind === 'guest-services-alert');
  for (const m of [guestMail, alertMail]) {
    assert.match(m.text, /Adults \(16 and over\): 3/);
    assert.match(m.text, /Children \(under 16\): 2/);
    assert.match(m.html, /Adults \(16 and over\)/);
    assert.match(m.html, /Children \(under 16\)/);
  }
  const row = store.state.appsheet[0].wouldSend.body.Rows[0];
  assert.equal(row.Adults, 3);
  assert.equal(row.Children, 2);
  assert.equal(row.Guests, undefined);
  assert.equal(store.state.appsheet[0].dryRun, true);
});

test('inventory rule still works behind the scenes: a hold or booking on EITHER option blocks BOTH', async () => {
  const { service, paystack } = setup();
  const one = await service.startCheckout(stay({ room: 'one' })); // nights Dec 24, 25
  for (const room of ['one', 'two']) {
    const q = service.quote(stay({ room, adults: 2 }));
    assert.equal(q.ok, false, `${room} should be blocked while the other is held`);
    assert.deepEqual(q.unavailable.map((u) => u.date), ['2026-12-24', '2026-12-25']);
  }
  // partial overlap blocked as well
  assert.equal(service.quote(stay({ room: 'two', checkIn: '2026-12-25', checkOut: '2026-12-27' })).ok, false);
  // checkout day stays open: the next stay can start on the first stay's checkout date
  assert.equal(service.quote(stay({ room: 'two', checkIn: '2026-12-26', checkOut: '2026-12-28' })).ok, true);
  assert.equal(service.quote(stay({ room: 'one', checkIn: '2026-12-26', checkOut: '2026-12-28' })).ok, true);

  // confirmed booking blocks both as well
  paystack.markPaid(one.reference);
  await service.processPayment(one.reference, 'callback');
  assert.equal(service.quote(stay({ room: 'two' })).ok, false);
  assert.equal(service.quote(stay({ room: 'two', checkIn: '2026-12-26', checkOut: '2026-12-28' })).ok, true);
  assert.throws(() => service.createHold(stay({ room: 'two', adults: 2 })), (e) => e.status === 409);
});

test('checkout hold is 30 minutes by default', async () => {
  const { service, advance } = setup();
  assert.equal(service.settings().holdSeconds, 1800);
  const out = await service.startCheckout(stay());
  const b = Object.values(service.bookings)[0];
  assert.equal(b.expiresAt - NOW, 30 * 60 * 1000);
  advance(1799);
  assert.equal(service.publicBooking(out.reference).status, 'held');
  advance(2);
  assert.equal(service.publicBooking(out.reference).status, 'expired');
  assert.equal(service.quote(stay()).ok, true);
});

test('guest-facing pages no longer say the options are the same apartment', () => {
  const dir = path.join(__dirname, '..', 'public');
  for (const f of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(text, /same apartment|blocks the other|one blocks|share the same/i, f);
  }
  const emails = fs.readFileSync(path.join(__dirname, '..', 'lib', 'emails.js'), 'utf8');
  assert.doesNotMatch(emails, /same apartment|blocks the other/i);
});
