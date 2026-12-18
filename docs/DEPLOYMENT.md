# Setup and deployment

## Local
1. Install Node 18+ (`node -v`).
2. `npm start`, then open http://localhost:3000 (test tools at `/test-tools`).

## Real Paystack TEST mode
1. In the Paystack dashboard switch to **Test mode**, copy the **Test Secret Key** (`sk_test_...`).
2. Put it in `.env` as `PAYSTACK_SECRET_KEY`. Set `BASE_URL` to the public https URL of the prototype.
3. Dashboard > Settings > API Keys & Webhooks > **Test Webhook URL**: `https://<your-host>/api/paystack/webhook`.
4. Pay with a Paystack test card (see Paystack's "Test cards" docs). The page also works without the webhook: the redirect back verifies the payment itself.
(The Paystack TEST path was unit-tested against a fake HTTP layer here, not against Paystack itself, because this build environment had no outbound access. Do one real test payment on first deploy.)

## Host it (any Node host: Render, Railway, Fly.io, a VPS)
- Build: none. Start command: `npm start`. Node 18+.
- Environment: `BASE_URL` (https URL), `PAYSTACK_SECRET_KEY` (test), `DATA_DIR` (point at a persistent disk/volume, otherwise bookings reset on redeploy), `SITE_PASSWORD` (recommended for a shared test link; user is `swan`), optionally `TEST_TOOLS=false`.
- Health check: `GET /api/config`.
- Render: `render.yaml` is included (New > Blueprint > select this repo), then set `BASE_URL` to the service URL. Free tier has no persistent disk, so test data resets on restart.

## Demo script (for the short demo video, ~2 min)
1. Open the page on a phone-sized window. Pick two-bedroom, 3 adults and 2 children, tap a check-in then check-out. Show greyed-out nights, the "too short" night, and the 1-night rejection message.
2. Show price: rate x nights, deposit on its own line, total.
3. Enter details, "Hold these nights & pay", pay successfully. Show the confirmation page.
4. `/test-tools/inbox` (guest email + separate Guest Services alert), `/test-tools/appsheet`, then reload the calendar: the nights are now unavailable.
5. `/test-tools`: set hold length to 15 seconds, start another booking, close the payment page without paying, watch the nights show as "held", then free up after 15s. Afterwards set it back to 1800 (the 30-minute default).
`docs/demo-transcript.txt` is a recorded run of both flows.
