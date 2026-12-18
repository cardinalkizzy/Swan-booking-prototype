'use strict';
// Swan Luxury Homes - direct booking PROTOTYPE. Zero dependencies (Node 18+).
// Test mode only. Does not touch the live website, Hotelzify, Google listings, ads, or AppSheet.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URLSearchParams } = require('url');

const { Store } = require('./lib/store');
const { PaystackTestClient, MockPaystack } = require('./lib/paystack');
const { OutboxMailer } = require('./lib/emails');
const { AppSheetRecorder } = require('./lib/appsheet');
const { BookingService, BookingError } = require('./lib/booking');
const { sanitizePatch, mergePatch, getSettings } = require('./lib/settings');
const tools = require('./lib/testtools');

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function loadConfig(opts = {}) {
  const env = { ...process.env, ...(opts.env || {}) };
  const port = Number(opts.port ?? env.PORT ?? 3000);
  return {
    port,
    baseUrl: (opts.baseUrl || env.BASE_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/$/, ''),
    paystackKey: (env.PAYSTACK_SECRET_KEY || '').trim(),
    dataFile: opts.dataFile === undefined ? path.join(env.DATA_DIR || path.join(__dirname, 'data'), 'swan-prototype.json') : opts.dataFile,
    testTools: String(env.TEST_TOOLS ?? 'true') !== 'false',
    sitePassword: env.SITE_PASSWORD || '',
    guestServicesEmail: env.GUEST_SERVICES_EMAIL || 'guest-services@swan-test.invalid',
    appsheet: { appId: env.APPSHEET_APP_ID, table: env.APPSHEET_TABLE },
    clock: opts.clock,
    quiet: !!opts.quiet,
  };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };
const PUBLIC_DIR = path.join(__dirname, 'public');

function createApp(opts = {}) {
  const cfg = loadConfig(opts);
  const store = new Store(cfg.dataFile);
  const paystack = opts.paystack || (cfg.paystackKey
    ? new PaystackTestClient({ secretKey: cfg.paystackKey })
    : new MockPaystack({ store, baseUrl: cfg.baseUrl }));
  const logger = cfg.quiet ? { log() {}, error() {} } : console;
  const service = new BookingService({
    store, paystack, mailer: new OutboxMailer(store), appsheet: new AppSheetRecorder(store, cfg.appsheet),
    clock: cfg.clock, baseUrl: cfg.baseUrl, guestServicesEmail: cfg.guestServicesEmail, logger,
  });

  const json = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const html = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
  const redirect = (res, to) => { res.writeHead(303, { Location: to }); res.end(); };

  function readBody(req, limit = 64 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > limit) { reject(new BookingError('too_large', 'Request too large', { status: 413 })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }
  async function readJson(req) {
    const raw = await readBody(req);
    try { return raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { throw new BookingError('bad_json', 'Invalid JSON', { status: 400 }); }
  }
  async function readForm(req) { return Object.fromEntries(new URLSearchParams((await readBody(req)).toString('utf8'))); }

  function checkSitePassword(req) {
    if (!cfg.sitePassword) return true;
    const h = req.headers.authorization || '';
    if (!h.startsWith('Basic ')) return false;
    const [user, ...rest] = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':');
    const a = Buffer.from(rest.join(':')); const b = Buffer.from(cfg.sitePassword);
    return user === 'swan' && a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function serveStatic(res, pathname) {
    const rel = pathname === '/' ? 'index.html' : pathname === '/booking' ? 'booking.html' : pathname.replace(/^\/+/, '');
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
    return true;
  }

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'");
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const m = req.method;

    // Paystack must be able to reach the webhook without a password; it is protected by its signature.
    if (!(m === 'POST' && p === '/api/paystack/webhook') && !checkSitePassword(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Swan prototype"' });
      return res.end('Authentication required');
    }

    // ---- API ----
    if (m === 'GET' && p === '/api/config') {
      const s = service.settings();
      return json(res, 200, { rates: s.rates, depositNgn: s.depositNgn, minNights: s.minNights, maxNights: s.maxNights, maxAdults: s.maxAdults, maxChildren: s.maxChildren, holdSeconds: s.holdSeconds, currency: s.currency, mode: paystack.mode, testTools: cfg.testTools });
    }
    if (m === 'GET' && p === '/api/availability') return json(res, 200, service.availability());
    if (m === 'POST' && p === '/api/quote') return json(res, 200, service.quote(await readJson(req)));
    if (m === 'POST' && p === '/api/checkout') return json(res, 201, await service.startCheckout(await readJson(req)));
    if (m === 'POST' && p === '/api/payments/verify') {
      const { reference } = await readJson(req);
      if (typeof reference !== 'string') throw new BookingError('bad_request', 'reference required');
      const r = await service.processPayment(reference, 'callback');
      if (r.result === 'unknown_reference') throw new BookingError('not_found', 'Booking not found', { status: 404 });
      return json(res, 200, { result: r.result, booking: service.publicBooking(reference) });
    }
    if (m === 'POST' && p === '/api/payments/retry') {
      const { reference } = await readJson(req);
      return json(res, 200, await service.retryPayment(String(reference)));
    }
    if (m === 'GET' && p === '/api/booking') {
      const b = service.publicBooking(url.searchParams.get('reference') || '');
      return b ? json(res, 200, b) : json(res, 404, { error: { code: 'not_found', message: 'Booking not found' } });
    }
    if (m === 'POST' && p === '/api/paystack/webhook') {
      const raw = await readBody(req);
      const r = await service.handleWebhook(raw, req.headers['x-paystack-signature']);
      return json(res, r.status, r.body);
    }

    // ---- Paystack simulator (only when no test key is configured) ----
    if (paystack.mode === 'mock' && p === '/mock-paystack/checkout' && m === 'GET') {
      const tx = store.state.mockTx[url.searchParams.get('reference') || ''];
      return tx ? html(res, 200, tools.mockCheckoutPage(tx)) : html(res, 404, 'Unknown reference');
    }
    if (paystack.mode === 'mock' && p === '/mock-paystack/action' && m === 'POST') {
      const f = await readForm(req);
      const tx = store.state.mockTx[f.reference];
      if (!tx) return html(res, 404, 'Unknown reference');
      if (f.action === 'success' || f.action === 'success_dup') {
        paystack.markPaid(f.reference);
        const hooks = f.action === 'success_dup' ? 3 : 1;
        await Promise.all(Array.from({ length: hooks }, () => { const w = paystack.buildWebhook(f.reference); return service.handleWebhook(w.raw, w.signature); }));
      }
      return redirect(res, `${tx.callbackUrl}&trxref=${encodeURIComponent(f.reference)}`);
    }

    // ---- Test tools ----
    if (cfg.testTools && p.startsWith('/test-tools')) {
      if (m === 'GET' && p === '/test-tools') return html(res, 200, tools.overviewPage(service, url.searchParams.get('msg')));
      if (m === 'GET' && p === '/test-tools/inbox') return html(res, 200, tools.inboxPage(service));
      if (m === 'GET' && p === '/test-tools/appsheet') return html(res, 200, tools.appsheetPage(service));
      if (m === 'POST' && p === '/test-tools/settings') {
        try {
          const patch = sanitizePatch(await readForm(req));
          store.state.settings = mergePatch(store.state.settings, patch);
          store.save();
          return redirect(res, '/test-tools?msg=' + encodeURIComponent('Settings saved'));
        } catch (e) { return redirect(res, '/test-tools?msg=' + encodeURIComponent(e.message)); }
      }
      if (m === 'POST' && p === '/test-tools/reset') { store.reset(); return redirect(res, '/test-tools?msg=' + encodeURIComponent('Test data cleared')); }
    }

    if (m === 'GET' && serveStatic(res, p)) return;
    return json(res, 404, { error: { code: 'not_found', message: 'Not found' } });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (e instanceof BookingError) return json(res, e.status, { error: { code: e.code, message: e.message, details: e.details } });
      logger.error('Unhandled error', e);
      if (!res.headersSent) json(res, 500, { error: { code: 'server_error', message: 'Something went wrong' } });
    });
  });

  const sweeper = setInterval(() => { try { service.sweepExpired(); } catch (e) { logger.error(e); } }, 5000);
  sweeper.unref();
  server.on('close', () => clearInterval(sweeper));

  return { server, service, store, cfg, paystack };
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '.env'));
  const app = createApp();
  app.server.listen(app.cfg.port, () => {
    console.log(`Swan booking prototype running at ${app.cfg.baseUrl}`);
    console.log(`Payments: ${app.paystack.mode === 'mock' ? 'LOCAL SIMULATOR (no Paystack key set)' : 'Paystack TEST mode'}`);
    if (app.cfg.testTools) console.log(`Test tools: ${app.cfg.baseUrl}/test-tools`);
  });
}

module.exports = { createApp, loadConfig, getSettings };
