'use strict';
// Email templates + the test-inbox mailer. Nothing here sends real email:
// messages are written to the test inbox (viewable at /test-tools/inbox).

const crypto = require('crypto');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const naira = (n) => '₦' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const ROOM_LABEL = { one: 'One-bedroom', two: 'Two-bedroom' };

function prettyDate(d) {
  return new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function shell(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;background:#0d1117;font-family:Georgia,serif;color:#eae6dc">
<div style="max-width:560px;margin:0 auto;padding:28px 20px">
<div style="text-align:center;border-bottom:1px solid #c8a45a;padding-bottom:16px;margin-bottom:20px">
<div style="font-size:24px;letter-spacing:1px;color:#c8a45a">Swan Luxury Homes</div>
<div style="font-size:12px;color:#9aa4b2;margin-top:4px">${esc(title)}</div></div>
<div style="background:#3a2f12;color:#f5e3b0;padding:8px 12px;font:12px sans-serif;margin-bottom:16px">TEST EMAIL · prototype only · no real booking or payment</div>
${bodyHtml}</div></body></html>`;
}

function summaryRows(b) {
  const p = b.pricing;
  const rows = [
    ['Booking reference', b.confirmedReference || ''],
    ['Apartment option', ROOM_LABEL[b.room]],
    ['Adults (16 and over)', String(b.adults)],
    ['Children (under 16)', String(b.children)],
    ['Check-in', prettyDate(b.checkIn)],
    ['Check-out', prettyDate(b.checkOut)],
    ['Nights', String(p.nightCount)],
    ['Nightly rate', naira(p.nightlyRate)],
    ['Stay total', naira(p.subtotal)],
    ['Refundable deposit (shown separately)', naira(p.deposit)],
    ['Total paid (TEST)', naira(p.total)],
  ];
  return rows;
}

function guestConfirmation(b) {
  const rows = summaryRows(b);
  const html = shell('Booking confirmation', `
<p style="font-size:18px;margin:0 0 12px">Thank you, ${esc(b.guest.name)} - your stay is confirmed.</p>
<table style="width:100%;border-collapse:collapse;font:14px sans-serif">${rows.map(([k, v]) =>
    `<tr><td style="padding:7px 0;border-bottom:1px solid #26303c;color:#9aa4b2">${esc(k)}</td><td style="padding:7px 0;border-bottom:1px solid #26303c;text-align:right">${esc(v)}</td></tr>`).join('')}</table>
<p style="font:13px sans-serif;color:#9aa4b2;margin-top:18px">This is a prototype test message. Arrival details would appear here in the live version.</p>`);
  const text = `[TEST] Swan Luxury Homes - booking confirmation\n\nThank you, ${b.guest.name} - your stay is confirmed.\n\n` +
    rows.map(([k, v]) => `${k}: ${v}`).join('\n') + '\n\nPrototype test message - no real booking or payment.\n';
  return { kind: 'guest-confirmation', to: b.guest.email, subject: `[TEST] Your Swan Luxury Homes booking ${b.confirmedReference}`, text, html };
}

function guestServicesAlert(b, to) {
  const rows = [...summaryRows(b), ['Guest name', b.guest.name], ['Guest email', b.guest.email], ['Guest phone', b.guest.phone], ['Payment mode', 'Paystack TEST']];
  const html = shell('Guest Services alert', `
<p style="font-size:18px;margin:0 0 12px">New direct booking (test)</p>
<table style="width:100%;border-collapse:collapse;font:14px sans-serif">${rows.map(([k, v]) =>
    `<tr><td style="padding:7px 0;border-bottom:1px solid #26303c;color:#9aa4b2">${esc(k)}</td><td style="padding:7px 0;border-bottom:1px solid #26303c;text-align:right">${esc(v)}</td></tr>`).join('')}</table>
<p style="font:13px sans-serif;color:#9aa4b2;margin-top:18px">Action in the live version: prepare arrival for this guest. In this prototype nothing external has been updated.</p>`);
  const text = `[TEST] New direct booking\n\n` + rows.map(([k, v]) => `${k}: ${v}`).join('\n') + '\n';
  return { kind: 'guest-services-alert', to, subject: `[TEST] New direct booking ${b.confirmedReference} · ${prettyDate(b.checkIn)} - ${prettyDate(b.checkOut)}`, text, html };
}

function guestServicesIssue(b, to, headline, detail) {
  const text = `[TEST] ATTENTION: ${headline}\n\nBooking ${b.id}\nGuest: ${b.guest.name} <${b.guest.email}>\nStay: ${b.checkIn} to ${b.checkOut} (${b.room})\n\n${detail}\n`;
  const html = shell('Guest Services - needs attention', `<p style="font-size:18px;margin:0 0 12px">${esc(headline)}</p><pre style="font:13px monospace;white-space:pre-wrap;color:#eae6dc">${esc(text)}</pre>`);
  return { kind: 'guest-services-issue', to, subject: `[TEST] ATTENTION: ${headline}`, text, html };
}

class OutboxMailer {
  constructor(store) { this.store = store; }
  async send(msg) {
    const box = this.store.state.outbox;
    box.unshift({ id: crypto.randomBytes(4).toString('hex'), at: new Date().toISOString(), from: 'bookings@swan-test.invalid', ...msg });
    if (box.length > 200) box.length = 200;
    this.store.save();
  }
}

module.exports = { guestConfirmation, guestServicesAlert, guestServicesIssue, OutboxMailer, esc, naira, prettyDate, ROOM_LABEL };
