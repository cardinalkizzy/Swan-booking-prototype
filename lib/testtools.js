'use strict';
// Server-rendered pages for reviewers: /test-tools (overview + settings), /test-tools/inbox, /test-tools/appsheet.
// Only mounted when TEST_TOOLS=true.

const { esc, naira, ROOM_LABEL } = require('./emails');
const { SUGGESTED_TABLE } = require('./appsheet');

function layout(title, active, body) {
  const nav = [['/test-tools', 'Overview'], ['/test-tools/inbox', 'Test inbox'], ['/test-tools/appsheet', 'AppSheet preview']]
    .map(([href, label]) => `<a href="${href}"${href === active ? ' class="on"' : ''}>${label}</a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Swan prototype test tools</title><link rel="stylesheet" href="/styles.css"></head>
<body class="tools"><div class="banner">PROTOTYPE · TEST TOOLS · nothing here touches live systems</div>
<header class="site"><span class="wordmark">Swan Luxury Homes</span><p class="tag">Test tools</p></header>
<nav class="toolnav"><a href="/">← Booking page</a>${nav}</nav><main>${body}</main></body></html>`;
}

function overviewPage(service, flash) {
  const s = service.settings();
  service.sweepExpired();
  const rows = Object.values(service.bookings).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const table = rows.length ? `<div class="scroll"><table class="t"><thead><tr><th>Booking</th><th>Status</th><th>Option</th><th>Stay</th><th>Total</th><th>Guest</th><th>Log</th></tr></thead><tbody>${rows.map((b) => `
<tr><td><code>${esc(b.id)}</code></td><td><span class="pill ${esc(b.status)}">${esc(b.status.replace('_', ' '))}</span>${b.status === 'held' ? `<br><small>expires ${esc(new Date(b.expiresAt).toISOString().slice(11, 19))} UTC</small>` : ''}</td>
<td>${esc(ROOM_LABEL[b.room])} · ${b.adults} adults, ${b.children} children</td><td>${esc(b.checkIn)} → ${esc(b.checkOut)}</td><td>${esc(naira(b.pricing.total))}</td><td>${esc(b.guest.name)}</td>
<td><details><summary>${(b.events || []).length} events</summary><ul class="log">${(b.events || []).map((e) => `<li><time>${esc(e.at.slice(11, 19))}</time> <b>${esc(e.type)}</b> ${esc(e.detail)}</li>`).join('')}</ul></details></td></tr>`).join('')}
</tbody></table></div>` : '<p class="muted">No bookings yet. Make one on the booking page.</p>';

  return layout('Overview', '/test-tools', `
${flash ? `<p class="flash">${esc(flash)}</p>` : ''}
<section class="card"><h2>Test settings</h2>
<p class="muted">Used immediately for new quotes and holds. Existing holds keep the price they were created with.</p>
<form method="post" action="/test-tools/settings" class="grid2">
<label>One-bedroom rate (₦ / night)<input name="rateOne" type="number" min="1000" step="1" value="${s.rates.one}"></label>
<label>Two-bedroom rate (₦ / night)<input name="rateTwo" type="number" min="1000" step="1" value="${s.rates.two}"></label>
<label>Test deposit (₦, shown separately; 0 = off)<input name="depositNgn" type="number" min="0" step="1" value="${s.depositNgn}"></label>
<label>Hold length (seconds)<input name="holdSeconds" type="number" min="10" max="3600" step="1" value="${s.holdSeconds}"></label>
<div class="full"><button class="btn" type="submit">Save settings</button></div></form></section>
<section class="card"><h2>Bookings &amp; holds</h2>${table}
<form method="post" action="/test-tools/reset" onsubmit="return confirm('Clear all test bookings, inbox and previews?')"><button class="btn ghost" type="submit">Reset test data</button></form></section>`);
}

function inboxPage(service) {
  const box = service.store.state.outbox;
  const items = box.length ? box.map((m) => `
<article class="card mail"><div class="mailhead"><span class="pill ${m.kind === 'guest-confirmation' ? 'confirmed' : 'held'}">${esc(m.kind)}</span> <time>${esc(m.at.replace('T', ' ').slice(0, 19))} UTC</time></div>
<p><b>To:</b> ${esc(m.to)}<br><b>From:</b> ${esc(m.from)}<br><b>Subject:</b> ${esc(m.subject)}</p>
<iframe sandbox title="${esc(m.subject)}" srcdoc="${esc(m.html)}" class="mailframe"></iframe></article>`).join('') : '<p class="muted">The test inbox is empty. Complete a test payment to see the confirmation email and the separate Guest Services alert.</p>';
  return layout('Test inbox', '/test-tools/inbox', `<p class="muted">Messages are stored here instead of being sent. Nothing leaves this server.</p>${items}`);
}

function appsheetPage(service) {
  const list = service.store.state.appsheet;
  const previews = list.length ? list.map((p) => `
<article class="card"><div class="mailhead"><span class="pill held">dry run</span> booking <code>${esc(p.bookingId)}</code> <time>${esc(p.builtAt.slice(11, 19))} UTC</time></div>
<p class="muted">This is the request the live version would send to AppSheet. It was <b>not</b> sent.</p>
<pre class="code">${esc(JSON.stringify(p.wouldSend, null, 2))}</pre></article>`).join('') : '<p class="muted">No previews yet. They appear after a verified test payment.</p>';
  const cols = `<div class="scroll"><table class="t"><thead><tr><th>Column</th><th>Type</th></tr></thead><tbody>${SUGGESTED_TABLE.columns.map(([c, t]) => `<tr><td><code>${esc(c)}</code></td><td>${esc(t)}</td></tr>`).join('')}</tbody></table></div>`;
  return layout('AppSheet preview', '/test-tools/appsheet', `
<section class="card"><h2>How a booking would be recorded</h2>
<p class="muted">Table <code>${esc(SUGGESTED_TABLE.name)}</code>. ${esc(SUGGESTED_TABLE.note)} The prototype never contacts AppSheet and holds no AppSheet key.</p>${cols}</section>${previews}`);
}

function mockCheckoutPage(tx) {
  const amount = naira(tx.amount / 100);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Paystack test checkout (simulator)</title><link rel="stylesheet" href="/styles.css"></head>
<body class="mock"><div class="banner">LOCAL SIMULATOR of the Paystack checkout · test mode · no money moves</div>
<main><section class="card"><h1 class="mockh">Paystack <small>(simulated)</small></h1>
<p>Paying <b>${esc(amount)}</b> to Swan Luxury Homes (test)<br><span class="muted">${esc(tx.email)} · ref <code>${esc(tx.reference)}</code></span></p>
<form method="post" action="/mock-paystack/action"><input type="hidden" name="reference" value="${esc(tx.reference)}">
<button class="btn" name="action" value="success">Pay successfully (test card)</button>
<button class="btn ghost" name="action" value="success_dup">Pay + deliver the webhook 3× at once</button>
<button class="btn ghost" name="action" value="abandon">Close without paying</button></form>
<p class="muted">With a real Paystack TEST key this page is replaced by Paystack's own hosted checkout.</p></section></main></body></html>`;
}

module.exports = { overviewPage, inboxPage, appsheetPage, mockCheckoutPage };
