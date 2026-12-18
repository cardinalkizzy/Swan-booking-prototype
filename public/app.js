'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const ROOMS = { one: 'One-bedroom', two: 'Two-bedroom' };
  const state = { cfg: null, avail: new Map(), today: null, room: 'one', adults: 2, children: 0, checkIn: null, checkOut: null, month: null, firstMonth: null, quoteToken: 0 };

  // ---------- helpers ----------
  const naira = (n) => '₦' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const utc = (s) => new Date(s + 'T00:00:00Z');
  const addDays = (s, n) => { const d = utc(s); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const diffDays = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
  const short = (s) => utc(s).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const long = (s) => utc(s).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const addMonths = (first, n) => { const [y, m] = first.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v); }
    for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const show = (el, on) => el.classList.toggle('hidden', !on);
  function setMsg(el, text, info) { el.className = 'msg' + (info ? ' info' : ''); el.textContent = text; }
  function clearMsg(el) { el.className = 'msg hidden'; el.textContent = ''; }
  async function api(path, opts) {
    const res = await fetch(path, opts && opts.body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) } : undefined);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error((data.error && data.error.message) || 'Request failed'); e.code = data.error && data.error.code; e.details = data.error && data.error.details; e.status = res.status; throw e; }
    return data;
  }

  // ---------- room + guests ----------
  function renderOptions() {
    const box = $('options');
    box.replaceChildren(...Object.keys(ROOMS).map((key) => h('button', {
      type: 'button', class: 'opt', role: 'radio', 'aria-checked': String(state.room === key),
      onclick: () => { state.room = key; clampGuests(); renderOptions(); renderGuests(); onSelectionChanged(); },
    }, h('b', {}, ROOMS[key]), h('div', { class: 'rate' }, naira(state.cfg.rates[key]) + ' / night'), h('small', {}, `Up to ${state.cfg.maxAdults[key]} adults + ${state.cfg.maxChildren} children`))));
  }
  function clampGuests() {
    state.adults = Math.max(1, Math.min(state.adults, state.cfg.maxAdults[state.room]));
    state.children = Math.max(0, Math.min(state.children, state.cfg.maxChildren));
  }
  function renderGuests() {
    const maxA = state.cfg.maxAdults[state.room];
    const maxC = state.cfg.maxChildren;
    $('a-val').textContent = String(state.adults);
    $('c-val').textContent = String(state.children);
    $('a-minus').disabled = state.adults <= 1;
    $('a-plus').disabled = state.adults >= maxA;
    $('c-minus').disabled = state.children <= 0;
    $('c-plus').disabled = state.children >= maxC;
    $('g-note').textContent = `${ROOMS[state.room]}: up to ${maxA} adults (16 and over). Up to ${maxC} children (under 16) with either option.`;
  }

  // ---------- date rules (mirrors the server; the server is the real enforcer) ----------
  function rangeIssue(ci, co) {
    const n = diffDays(ci, co);
    if (n < state.cfg.minNights) return `Minimum stay is ${state.cfg.minNights} nights. Choose a check-out at least ${state.cfg.minNights} nights after check-in.`;
    if (n > state.cfg.maxNights) return `Maximum stay online is ${state.cfg.maxNights} nights.`;
    const bad = [];
    for (let d = ci; d < co; d = addDays(d, 1)) { const i = state.avail.get(d); if (!i || !i.available) bad.push(short(d)); }
    if (bad.length) return `Not available for your dates: ${bad.join(', ')}. Please choose different dates.`;
    return null;
  }

  function pick(date) {
    clearMsg($('cal-msg'));
    const info = state.avail.get(date);
    if (!info || info.reason === 'past') return;
    const startNew = !state.checkIn || state.checkOut;
    if (startNew || date <= state.checkIn) {
      if (!info.available) return explainUnavailable(date, info);
      state.checkIn = date; state.checkOut = null;
    } else {
      const issue = rangeIssue(state.checkIn, date);
      if (issue) return setMsg($('cal-msg'), issue);
      state.checkOut = date;
    }
    onSelectionChanged();
  }

  function explainUnavailable(date, info) {
    const why = info.reason === 'held' ? 'is being held by another guest right now (it may free up if they do not pay)'
      : info.reason === 'min_stay' ? `is a single free night - too short to book on its own (${state.cfg.minNights}-night minimum)`
        : 'is not available';
    setMsg($('cal-msg'), `${long(date)} ${why}.`);
  }

  // ---------- calendar ----------
  function renderCalendar() {
    const first = state.month;
    const [y, m] = first.split('-').map(Number);
    $('month-label').textContent = utc(first).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    $('prev').disabled = first <= state.firstMonth;
    $('next').disabled = first >= addMonths(state.firstMonth, 12);
    const cal = $('cal');
    const cells = [];
    for (let i = 0; i < utc(first).getUTCDay(); i++) cells.push(h('div', { class: 'day blank' }));
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (let d = 1; d <= days; d++) {
      const date = `${first.slice(0, 8)}${String(d).padStart(2, '0')}`;
      const info = state.avail.get(date) || { available: false, reason: 'blocked' };
      const cls = ['day'];
      let label = long(date) + ', ';
      if (info.reason === 'past') { cls.push('past'); label += 'past'; }
      else if (!info.available) {
        cls.push('na', info.reason || 'blocked');
        label += info.reason === 'held' ? 'held by another guest' : info.reason === 'min_stay' ? 'too short to book' : 'unavailable';
        if (state.checkIn && !state.checkOut && date > state.checkIn && !rangeIssue(state.checkIn, date)) { cls.push('coout'); label += ', can be your check-out day'; }
      } else label += 'available';
      if (state.checkIn === date) { cls.push('start'); label += ', check-in'; }
      if (state.checkOut === date) { cls.push('end'); label += ', check-out'; }
      if (state.checkIn && state.checkOut && date > state.checkIn && date < state.checkOut) cls.push('inrange');
      cells.push(h('button', { type: 'button', class: cls.join(' '), 'aria-label': label, 'aria-disabled': String(info.reason === 'past'), onclick: () => pick(date) }, String(d)));
    }
    cal.replaceChildren(...cells);
  }

  function renderUnavailableList() {
    const runs = [];
    for (const [date, i] of [...state.avail.entries()].sort()) {
      if (i.available || i.reason === 'past') continue;
      const last = runs[runs.length - 1];
      if (last && last.reason === i.reason && addDays(last.end, 1) === date) last.end = date;
      else runs.push({ start: date, end: date, reason: i.reason });
    }
    const chips = runs.slice(0, 14).map((r) => {
      const n = diffDays(r.start, r.end) + 1;
      const range = n > 1 ? `${short(r.start)} – ${short(r.end)}` : short(r.start);
      const tag = r.reason === 'held' ? ' · held' : r.reason === 'min_stay' ? ' · too short' : r.reason === 'booked' ? ' · booked' : '';
      return h('span', { class: 'chip' + (r.reason === 'held' ? ' held' : '') }, range + tag);
    });
    $('unavail-list').replaceChildren(...(chips.length ? chips : [h('span', { class: 'muted' }, 'None in the next few months.')]));
  }

  function renderSummary() {
    const el = $('sel-summary');
    if (!state.checkIn) el.textContent = 'Choose your check-in date.';
    else if (!state.checkOut) el.textContent = `Check-in ${short(state.checkIn)}. Now choose your check-out date (at least ${state.cfg.minNights} nights later).`;
    else el.textContent = `Check-in ${short(state.checkIn)} → check-out ${short(state.checkOut)} · ${diffDays(state.checkIn, state.checkOut)} nights`;
  }

  // ---------- quote ----------
  async function onSelectionChanged() {
    renderCalendar(); renderSummary();
    show($('price-card'), false); show($('pay-card'), false);
    if (!(state.checkIn && state.checkOut)) return;
    const token = ++state.quoteToken;
    try {
      const q = await api('/api/quote', { body: { room: state.room, adults: state.adults, children: state.children, checkIn: state.checkIn, checkOut: state.checkOut } });
      if (token !== state.quoteToken) return;
      if (!q.ok) { setMsg($('cal-msg'), q.errors.map((e) => e.message).join(' ')); return; }
      renderPrice(q.pricing);
    } catch (e) { setMsg($('cal-msg'), e.message); }
  }

  function renderPrice(p) {
    const rows = [
      h('tr', {}, h('td', {}, `${naira(p.nightlyRate)} × ${p.nightCount} nights`), h('td', {}, naira(p.subtotal))),
    ];
    if (p.deposit > 0) rows.push(h('tr', { class: 'dep' }, h('td', {}, 'Refundable deposit (test)', h('small', {}, 'Shown separately - not part of the stay price')), h('td', {}, naira(p.deposit))));
    rows.push(h('tr', { class: 'total' }, h('td', {}, 'Total to pay now'), h('td', {}, naira(p.total))));
    $('price-table').replaceChildren(h('tbody', {}, rows));
    $('price-nights').replaceChildren(...p.nights.map((n) => h('div', {}, `${short(n.date)} · ${naira(n.rate)}`)));
    const s = state.cfg.holdSeconds;
    $('hold-note').textContent = `Your nights are held for ${s >= 120 ? Math.round(s / 60) + ' minutes' : s + ' seconds'} while you pay. If payment is not completed the hold expires and the nights are released.`;
    show($('price-card'), true); show($('pay-card'), true);
    $('price-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---------- checkout ----------
  async function submit(ev) {
    ev.preventDefault();
    const f = ev.target; const msg = $('form-msg'); clearMsg(msg);
    const btn = $('pay-btn'); btn.disabled = true; btn.textContent = 'Checking availability…';
    try {
      const out = await api('/api/checkout', { body: { room: state.room, adults: state.adults, children: state.children, checkIn: state.checkIn, checkOut: state.checkOut, guest: { name: f.name.value, email: f.email.value, phone: f.phone.value } } });
      btn.textContent = 'Taking you to payment…';
      window.location.href = out.authorizationUrl;
    } catch (e) {
      setMsg(msg, e.status === 409 ? 'Sorry - some of those nights were just taken. Please choose different dates.' : e.message);
      btn.disabled = false; btn.textContent = 'Hold these nights & pay';
      if (e.status === 409) { await loadAvailability(); state.checkIn = state.checkOut = null; onSelectionChanged(); }
    }
  }

  // ---------- boot ----------
  async function loadAvailability() {
    const a = await api('/api/availability');
    state.avail = new Map(a.nights.map((n) => [n.date, n]));
    state.today = a.today; state.firstMonth = a.from;
    renderUnavailableList();
  }

  async function init() {
    const [cfg] = await Promise.all([api('/api/config'), loadAvailability()]);
    state.cfg = cfg;
    state.month = state.firstMonth;
    $('min-n').textContent = cfg.minNights;
    document.querySelector('.banner').textContent = cfg.mode === 'mock'
      ? 'PROTOTYPE · test mode · payments use a local Paystack simulator · no real money or bookings'
      : 'PROTOTYPE · Paystack TEST mode · use Paystack test cards only · no real bookings';
    show($('tools-link'), cfg.testTools);
    $('cal-head').replaceChildren(...['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => h('div', { class: 'dow' }, d)));
    const bump = (key, d) => () => { state[key] += d; clampGuests(); renderGuests(); onSelectionChanged(); };
    $('a-minus').onclick = bump('adults', -1);
    $('a-plus').onclick = bump('adults', 1);
    $('c-minus').onclick = bump('children', -1);
    $('c-plus').onclick = bump('children', 1);
    $('prev').onclick = () => { state.month = addMonths(state.month, -1); renderCalendar(); };
    $('next').onclick = () => { state.month = addMonths(state.month, 1); renderCalendar(); };
    $('pay-form').addEventListener('submit', submit);
    renderOptions(); renderGuests(); renderCalendar(); renderSummary();
    // Keep the calendar honest while the page stays open (holds from other guests expire / appear).
    setInterval(() => loadAvailability().then(renderCalendar).catch(() => {}), 20000);
  }

  init().catch((e) => { document.body.prepend(h('div', { class: 'msg' }, 'Could not load the booking page: ' + e.message)); });
})();
