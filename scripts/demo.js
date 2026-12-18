'use strict';
// Scripted demo of the two flows Basil asked to see, run against a real local server
// using the built-in Paystack simulator:
//   A) a successful test payment  -> nights blocked, confirmation, test email, Guest Services alert, AppSheet preview
//   B) an unpaid hold             -> nights held, then released when the hold expires
// Usage: npm run demo   (takes about 15 seconds; uses a temporary data file)

const os = require('os');
const path = require('path');
const fs = require('fs');
const { createApp } = require('../server');

const PORT = 3111;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swan-demo-'));
const app = createApp({ port: PORT, baseUrl: `http://localhost:${PORT}`, dataFile: path.join(dataDir, 'demo.json'), quiet: true, env: { PAYSTACK_SECRET_KEY: '' } });
const base = `http://localhost:${PORT}`;
const naira = (n) => '₦' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const say = (s = '') => console.log(s);
const j = async (p, body) => { const r = await fetch(base + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined); return { status: r.status, body: await r.json() }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function firstFreeRun(nights, len, skip = 0) {
  let found = 0;
  for (let i = 0; i + len < nights.length; i++) {
    if (nights.slice(i, i + len).every((n) => n.available)) { if (found++ === skip) return nights[i].date; i += len; }
  }
  throw new Error('no free run');
}
const stateOf = (nights, date) => { const n = nights.find((x) => x.date === date); return n.available ? 'available' : `UNAVAILABLE (${n.reason})`; };

(async () => {
  await new Promise((r) => app.server.listen(PORT, r));
  const guest = { name: 'Demo Guest', email: 'demo.guest@example.test', phone: '+2348000000000' };
  say('SWAN DIRECT BOOKING PROTOTYPE - scripted demo (test mode, local Paystack simulator)');
  say('='.repeat(78));

  // ---------------- A: successful payment ----------------
  say('\nA. SUCCESSFUL TEST PAYMENT');
  let av = (await j('/api/availability')).body;
  const ci = firstFreeRun(av.nights, 3, 0);
  const co = addDays(ci, 3);
  say(`1. Guest picks the TWO-bedroom option, 3 adults + 2 children, ${ci} to ${co} (3 nights).`);
  const q = (await j('/api/quote', { room: 'two', adults: 3, children: 2, checkIn: ci, checkOut: co })).body;
  say(`2. Price shown before payment: ${naira(q.pricing.nightlyRate)} x ${q.pricing.nightCount} nights = ${naira(q.pricing.subtotal)}`);
  say(`   Test deposit (separate line):  ${naira(q.pricing.deposit)}`);
  say(`   Total to pay now:              ${naira(q.pricing.total)}`);
  say('3. Two-night minimum check: a 1-night request ->');
  const one = (await j('/api/quote', { room: 'two', adults: 2, children: 0, checkIn: ci, checkOut: addDays(ci, 1) })).body;
  say(`   rejected: "${one.errors[0].message}"`);

  const out = (await j('/api/checkout', { room: 'two', adults: 3, children: 2, checkIn: ci, checkOut: co, guest })).body;
  say(`4. Availability re-checked and nights HELD; payment started. Reference ${out.reference}`);
  av = (await j('/api/availability')).body;
  say(`   Night ${ci} is now: ${stateOf(av.nights, ci)}   <- held, and it blocks BOTH options (same apartment)`);
  const clash = await j('/api/checkout', { room: 'one', adults: 2, children: 0, checkIn: ci, checkOut: co, guest });
  say(`   Another guest trying the ONE-bedroom for the same nights: HTTP ${clash.status} "${clash.body.error.message}"`);

  say('5. Guest pays on the (simulated) Paystack page. Paystack sends the webhook 3x at once, then redirects back.');
  await fetch(base + '/mock-paystack/action', { method: 'POST', body: new URLSearchParams({ reference: out.reference, action: 'success_dup' }), redirect: 'manual' });
  const v = (await j('/api/payments/verify', { reference: out.reference })).body;
  say(`6. Confirmation page checks the reference again: ${v.result}. Booking status: ${v.booking.status.toUpperCase()}`);
  say(`   Server verified reference, amount (${naira(v.booking.pricing.total)}) and currency (${v.booking.pricing.currency}) with Paystack before confirming.`);
  av = (await j('/api/availability')).body;
  say(`   Night ${ci} is now: ${stateOf(av.nights, ci)}`);
  const box = app.store.state.outbox;
  say(`7. Test inbox has ${box.length} messages (not 3x or 6x despite duplicate notifications):`);
  for (const m of [...box].reverse()) say(`   - [${m.kind}] to ${m.to}: ${m.subject}`);
  say(`8. Bookings in the system: ${Object.keys(app.store.state.bookings).length} (no duplicates)`);
  const as = app.store.state.appsheet[0];
  say(`9. AppSheet preview (dry run - NOT sent): ${as.wouldSend.method} ${as.wouldSend.url}`);
  say(`   Row: ${JSON.stringify(as.wouldSend.body.Rows[0])}`);

  // ---------------- B: unpaid hold expires ----------------
  say('\nB. UNPAID HOLD EXPIRING');
  app.store.state.settings = { ...app.store.state.settings, holdSeconds: 10 };
  say('1. Hold length set to 10 seconds for this demo (normally 30 minutes; editable in /test-tools).');
  av = (await j('/api/availability')).body;
  const ci2 = firstFreeRun(av.nights, 2, 1);
  const co2 = addDays(ci2, 2);
  const out2 = (await j('/api/checkout', { room: 'one', adults: 2, children: 0, checkIn: ci2, checkOut: co2, guest })).body;
  say(`2. Guest holds the ONE-bedroom ${ci2} to ${co2}, is sent to payment, and does NOT pay. Reference ${out2.reference}`);
  av = (await j('/api/availability')).body;
  say(`   Night ${ci2} is: ${stateOf(av.nights, ci2)}`);
  const hold = (await j('/api/booking?reference=' + out2.reference)).body;
  say(`   Hold status: ${hold.status} (${hold.secondsLeft}s left)`);
  say('3. Waiting for the hold to expire...');
  await sleep(11000);
  const after = (await j('/api/booking?reference=' + out2.reference)).body;
  av = (await j('/api/availability')).body;
  say(`4. Hold status: ${after.status.toUpperCase()}.  Night ${ci2} is now: ${stateOf(av.nights, ci2)}`);
  const noPay = (await j('/api/payments/verify', { reference: out2.reference })).body;
  say(`5. Checking the unpaid reference: ${noPay.result}; booking stays ${noPay.booking.status.toUpperCase()}, no email sent (inbox still ${app.store.state.outbox.length} messages).`);
  const again = await j('/api/checkout', { room: 'two', adults: 2, children: 0, checkIn: ci2, checkOut: co2, guest: { ...guest, email: 'next.guest@example.test' } });
  say(`6. Another guest can now hold those nights: HTTP ${again.status}`);

  say('\nDemo complete. Nothing live was touched: no real payments, no real email, no AppSheet writes.');
  app.server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.error('DEMO FAILED:', e); process.exit(1); });
