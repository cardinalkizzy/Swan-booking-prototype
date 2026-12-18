# Swan Luxury Homes - direct booking prototype

A separate, test-mode prototype of a direct booking page. It does **not** touch the live website, Hotelzify, Google listings, ads, the live AppSheet or any external calendar. No dependencies (Node 18+ only).

## Run it (2 minutes)
```
cd swan-booking-prototype
npm start            # http://localhost:3000
npm test             # 19 automated tests
npm run demo         # scripted demo: paid booking + unpaid hold expiring (~15s)
```
With no Paystack key the app uses a **built-in Paystack simulator**, so everything works offline. To use real **Paystack test mode**, copy `.env.example` to `.env` and set `PAYSTACK_SECRET_KEY=sk_test_...`. Live keys (`sk_live_`) are refused at startup.

## What it does (mapped to the brief)
| Brief | Where |
|---|---|
| 1-/2-bedroom, **adults (16+) and children (under 16)** counted separately (limits: 2 adults one-bedroom, 4 adults two-bedroom, up to 5 children either option; enforced again on the server), dates, unavailable nights, 2-night minimum. Behind the scenes a hold/booking on either option blocks both for the occupied nights; checkout day stays open (not mentioned on the guest pages) | `lib/booking.js` (`validateStay`, `blockedMap`, `availability`), `public/app.js` calendar. Enforced on the server; the page only mirrors it. Sample availability = `SAMPLE_BLOCKS` in `lib/booking.js`. |
| Nightly rates + full total before payment; editable test rates; deposit shown separately | `priceStay()`; edit rates/deposit/hold length at `/test-tools` (defaults ₦150,000 / ₦170,000, ₦50,000 test deposit, set 0 to remove) |
| Re-check availability + hold during checkout; Paystack test only; confirm only after server verifies reference, amount, currency; holds expire; repeat notifications create no duplicates | `createHold()` (sync re-check + hold), `processPayment()`, `handleWebhook()`, `sweepExpired()` |
| After verified payment: nights unavailable, branded confirmation page, confirmation email to test inbox, separate Guest Services alert, AppSheet recording shown | `public/booking.*`, `/test-tools/inbox`, `/test-tools/appsheet` (dry run only: no AppSheet code that sends, no AppSheet key) |

## Edge cases handled
- Two guests racing for the same night: only one hold succeeds.
- Checkout hold is 30 minutes by default (editable in `/test-tools`).
- Webhook + redirect + retries arriving together/repeatedly: one booking, one set of emails.
- Wrong amount or currency: rejected, Guest Services alerted, booking not confirmed.
- Forged webhook: bad signature refused; even a correctly signed "paid" event is re-verified with Paystack.
- Payment after the hold expired: confirmed if the nights are still free, otherwise flagged "needs refund" and Guest Services alerted.
- Second successful payment on one booking: flagged as duplicate for refund.
- Single free night between two blocks: shown "too short to book".

## Layout
`server.js` routes · `lib/` booking, paystack, emails (test inbox), appsheet (preview), settings, store · `public/` pages · `test/` tests · `scripts/demo.js` · `docs/`

## Known prototype limits
JSON-file storage (single process); no rate limiting/CAPTCHA; test inbox instead of a real mail service; availability is sample data, not synced with Hotelzify/Google calendars. See `docs/ADD-TO-SWANPRIME.md`.
