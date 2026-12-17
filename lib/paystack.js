'use strict';
// Paystack access. TEST MODE ONLY.
//  - PaystackTestClient talks to the real Paystack API using a TEST secret key (sk_test_...).
//    It refuses to be built with any other kind of key.
//  - MockPaystack is a local simulator with the same interface, so the whole flow can be
//    demonstrated with no keys and no network. It is switched on automatically when no key is set.

const crypto = require('crypto');

const MOCK_SECRET = 'sk_test_local_simulator_only';

function assertTestKey(key) {
  if (typeof key !== 'string' || !/^sk_test_[A-Za-z0-9_]+$/.test(key)) {
    throw new Error('Refusing to start: this prototype only accepts a Paystack TEST secret key (sk_test_...). Live keys are not allowed.');
  }
}

function signBody(rawBody, secret) {
  return crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
}

function verifyWebhookSignature(rawBody, signatureHeader, secret) {
  if (!signatureHeader || typeof signatureHeader !== 'string') return false;
  const expected = Buffer.from(signBody(rawBody, secret), 'hex');
  let given;
  try { given = Buffer.from(signatureHeader, 'hex'); } catch { return false; }
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

class PaystackTestClient {
  constructor({ secretKey, fetchImpl, baseUrl }) {
    assertTestKey(secretKey);
    this.secretKey = secretKey;
    this.mode = 'paystack-test';
    this.fetch = fetchImpl || globalThis.fetch;
    this.apiBase = baseUrl || 'https://api.paystack.co';
  }

  async _call(method, pathname, body) {
    const res = await this.fetch(this.apiBase + pathname, {
      method,
      headers: { Authorization: `Bearer ${this.secretKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* non-JSON error page */ }
    if (res.status >= 500 || (!json && !res.ok)) throw new Error(`Paystack HTTP ${res.status}`);
    return json || { status: false, message: `HTTP ${res.status}` };
  }

  async initializeTransaction({ email, amountKobo, reference, currency, callbackUrl, metadata }) {
    const json = await this._call('POST', '/transaction/initialize', {
      email, amount: amountKobo, reference, currency, callback_url: callbackUrl, metadata,
    });
    if (!json.status || !json.data) throw new Error(`Paystack refused to start the payment: ${json.message || 'unknown error'}`);
    return { authorizationUrl: json.data.authorization_url, accessCode: json.data.access_code };
  }

  async verifyTransaction(reference) {
    return this._call('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
  }
}

class MockPaystack {
  constructor({ store, baseUrl }) {
    this.store = store;
    this.baseUrl = baseUrl;
    this.secretKey = MOCK_SECRET;
    this.mode = 'mock';
  }

  get tx() { return this.store.state.mockTx; }

  async initializeTransaction({ email, amountKobo, reference, currency, callbackUrl, metadata }) {
    if (this.tx[reference]) throw new Error('Duplicate Transaction Reference');
    this.tx[reference] = {
      id: Object.keys(this.tx).length + 1, reference, email, amount: amountKobo, currency,
      callbackUrl, metadata, status: 'abandoned', createdAt: new Date().toISOString(),
    };
    this.store.save();
    return {
      authorizationUrl: `${this.baseUrl}/mock-paystack/checkout?reference=${encodeURIComponent(reference)}`,
      accessCode: 'mock_' + reference,
    };
  }

  async verifyTransaction(reference) {
    const t = this.tx[reference];
    if (!t) return { status: false, message: 'Transaction reference not found' };
    return {
      status: true,
      message: 'Verification successful',
      data: { id: t.id, status: t.status, reference: t.reference, amount: t.amount, currency: t.currency, paid_at: t.paidAt || null },
    };
  }

  // Simulator controls (used by the simulated checkout page and by tests)
  markPaid(reference, overrides = {}) {
    const t = this.tx[reference];
    if (!t) throw new Error('Unknown reference');
    Object.assign(t, { status: 'success', paidAt: new Date().toISOString() }, overrides);
    this.store.save();
  }

  buildWebhook(reference) {
    const t = this.tx[reference];
    const raw = Buffer.from(JSON.stringify({
      event: 'charge.success',
      data: { id: t.id, status: t.status, reference: t.reference, amount: t.amount, currency: t.currency, customer: { email: t.email } },
    }));
    return { raw, signature: signBody(raw, this.secretKey) };
  }
}

module.exports = { PaystackTestClient, MockPaystack, verifyWebhookSignature, signBody, assertTestKey, MOCK_SECRET };
