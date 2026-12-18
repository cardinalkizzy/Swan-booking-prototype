'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const naira = (n) => '₦' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const long = (s) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const reference = new URLSearchParams(location.search).get('reference') || new URLSearchParams(location.search).get('trxref');
  let timer = null; let poll = null; let testTools = false;

  async function call(path, body) {
    const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.error && data.error.message) || 'Request failed');
    return data;
  }

  function setHero(kind, icon, title, lead) {
    $('state').className = 'card hero ' + kind;
    $('icon').textContent = icon; $('title').textContent = title; $('lead').textContent = lead;
  }

  function rows(b) {
    const p = b.pricing;
    const list = [['Reference', b.paymentReference], ['Apartment option', b.roomLabel], ['Adults (16 and over)', b.adults], ['Children (under 16)', b.children], ['Check-in', long(b.checkIn)], ['Check-out', long(b.checkOut)], ['Nights', p.nightCount],
      ['Nightly rate', naira(p.nightlyRate)], ['Stay total', naira(p.subtotal)]];
    if (p.deposit > 0) list.push(['Refundable deposit (separate)', naira(p.deposit)]);
    list.push([b.status === 'confirmed' ? 'Total paid (test)' : 'Total due', naira(p.total)]);
    const tb = document.createElement('tbody');
    for (const [k, v] of list) { const tr = document.createElement('tr'); const a = document.createElement('td'); const c = document.createElement('td'); a.textContent = k; c.textContent = v; tr.append(a, c); tb.append(tr); }
    $('kv').replaceChildren(tb);
    $('details').classList.remove('hidden');
    $('actions').classList.remove('hidden');
  }

  function stopTimers() { clearInterval(timer); clearInterval(poll); $('countdown').classList.add('hidden'); }

  function render(b, result) {
    stopTimers();
    $('retry').classList.add('hidden'); $('inbox').classList.add('hidden');
    if (b.status === 'confirmed') {
      setHero('', '✓', `You're booked, ${b.guestName.split(' ')[0]}`, `Your stay is confirmed. A confirmation email was sent to ${b.emailMasked} (test inbox only).`);
      rows(b);
      if (testTools) $('inbox').classList.remove('hidden');
    } else if (b.status === 'held') {
      setHero('warn', '…', 'Payment not completed yet', 'Your nights are still held for you. Complete the payment before the hold runs out.');
      rows(b);
      const cd = $('countdown'); cd.classList.remove('hidden');
      let left = b.secondsLeft;
      const tick = () => { cd.textContent = `Hold expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`; if (left-- <= 0) { stopTimers(); refresh(); } };
      tick(); timer = setInterval(tick, 1000);
      $('retry').classList.remove('hidden');
      poll = setInterval(refresh, 4000);
    } else if (b.status === 'needs_refund') {
      setHero('bad', '!', 'We need to refund your payment', 'Your payment arrived after the hold expired and the nights have since been booked. Guest Services has been alerted to refund you.');
      rows(b);
    } else if (result === 'mismatch') {
      setHero('bad', '!', 'We could not match your payment', 'The payment did not match this booking, so it was not confirmed. Guest Services has been alerted.');
      rows(b);
    } else {
      setHero('bad', '×', 'This hold has expired', 'The payment was not completed in time, so the nights were released. You can pick your dates again.');
      rows(b);
    }
  }

  async function refresh() {
    try { render(await call('/api/booking?reference=' + encodeURIComponent(reference))); } catch (e) { /* keep last view */ }
  }

  async function start() {
    if (!reference) { setHero('bad', '×', 'No booking found', 'This page needs a booking reference.'); $('actions').classList.remove('hidden'); return; }
    try { testTools = (await call('/api/config')).testTools; } catch (e) { /* ignore */ }
    try {
      const out = await call('/api/payments/verify', { reference });
      render(out.booking, out.result);
    } catch (e) {
      setHero('bad', '!', 'We could not check your payment', e.message + ' Please refresh in a moment.'); $('actions').classList.remove('hidden');
    }
  }

  $('retry').addEventListener('click', async (ev) => {
    ev.preventDefault();
    try { const out = await call('/api/payments/retry', { reference }); window.location.href = out.authorizationUrl; }
    catch (e) { setHero('bad', '×', 'Could not restart payment', e.message); refresh(); }
  });

  start();
})();
