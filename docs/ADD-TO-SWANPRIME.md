# Adding this later as a separate page on swanprime.com (without replacing Hotelzify)

**Placement (pick one):** a subdomain such as `book.swanprime.com` (a DNS CNAME to the host; simplest, no change to the main site beyond a "Book direct" link), or a path such as `swanprime.com/book-direct` via a reverse-proxy rule. Hotelzify stays as is; the new page is just another link.

**Must-haves before real guests**
1. **One source of truth for availability.** The apartment is also sold through Hotelzify and Google. Sample data must be replaced by real availability (Hotelzify/channel-manager API or iCal import) and every direct booking must be exported back (iCal feed or API). Without this, double bookings are possible. This is the biggest item.
2. Real database (e.g. Postgres) with a uniqueness rule on booked/held nights, replacing the JSON file.
3. Paystack live keys (only with Basil's approval), live webhook URL, refund process for the "needs refund" cases the app already flags.
4. Real email sending (SMTP/transactional provider with SPF/DKIM on swanprime.com). Swap the `send()` in `lib/emails.js`.
5. AppSheet: a new `DirectBookings` table plus an API key kept server-side; turn the preview in `lib/appsheet.js` into a real call, after review.
6. Guest-facing content: cancellation/refund policy, house rules, terms, privacy notice (Nigeria Data Protection Act), final rates/taxes/deposit rules.
7. Rate limiting/CAPTCHA, monitoring and backups, remove `/test-tools`, set `TEST_TOOLS=false`.
8. Analytics/ads: add tracking only on the new page; existing ad and Google listing settings need no change.
