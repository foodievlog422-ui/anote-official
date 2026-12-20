'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createExnPayOrder, checkExnPayStatus } = require('./exnpay.js');

const CFG = { apiKey: 'test-key', baseUrl: 'https://exn-pay.example.invalid' };
const ORDER = { id: 'WALLET-TEST', amountPaise: 14900, remark: 'deposit' };
const OK = { status: true, result: { payment_url: 'https://pay.example.invalid/x', charged_amount: 149.07 } };

function resp(status, json, headers) {
  return {
    status,
    headers: { get: (name) => (headers || {})[String(name).toLowerCase()] || null },
    json: async () => { if (json == null) throw new Error('not json'); return json; },
  };
}
function harness(script) {
  const calls = [];
  const sleeps = [];
  let i = 0;
  const fetchImpl = async (url, opts) => {
    calls.push({ url, fields: Object.fromEntries(new URLSearchParams(opts.body)) });
    const step = script[Math.min(i++, script.length - 1)];
    if (step instanceof Error) throw step;
    return step;
  };
  return { calls, sleeps, opts: { fetchImpl, sleepImpl: async (ms) => { sleeps.push(ms); } } };
}

test('EXN Pay retry: 429 plain-text then success, same order_id resent', async () => {
  const h = harness([resp(429, null), resp(200, OK)]);
  const out = await createExnPayOrder(CFG, ORDER, h.opts);
  assert.equal(out.paymentUrl, OK.result.payment_url);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[0].fields.order_id, 'WALLET-TEST');
  assert.equal(h.calls[1].fields.order_id, 'WALLET-TEST');
  assert.deepEqual(h.sleeps, [1500]);
});

test('EXN Pay retry: 5xx + network error, backoff 1.5s then 4s', async () => {
  const h = harness([resp(503, null), new Error('socket hang up'), resp(200, OK)]);
  const out = await createExnPayOrder(CFG, ORDER, h.opts);
  assert.equal(out.chargedAmount, 149.07);
  assert.equal(h.calls.length, 3);
  assert.deepEqual(h.sleeps, [1500, 4000]);
});

test('EXN Pay retry: Retry-After honoured and capped at 10s', async () => {
  const h = harness([
    resp(429, null, { 'retry-after': '2' }),
    resp(429, null, { 'retry-after': '120' }),
    resp(200, OK),
  ]);
  await createExnPayOrder(CFG, ORDER, h.opts);
  assert.deepEqual(h.sleeps, [2000, 10000]);
});

test('EXN Pay retry: persistent 429 throws rate-limited after 2 retries', async () => {
  const h = harness([resp(429, null)]);
  await assert.rejects(createExnPayOrder(CFG, ORDER, h.opts),
    (e) => e.code === 'EXNPAY_RATE_LIMITED' && e.rateLimited === true && e.httpStatus === 429);
  assert.equal(h.calls.length, 3);
});

test('EXN Pay retry: 4xx validation/auth is never retried', async () => {
  const h = harness([resp(401, { status: false, message: 'Invalid token' })]);
  await assert.rejects(createExnPayOrder(CFG, ORDER, h.opts),
    (e) => e.code === 'EXNPAY_REJECTED' && e.httpStatus === 401);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.sleeps, []);
});

test('EXN Pay status check also retries 429', async () => {
  const h = harness([
    resp(429, null),
    resp(200, { result: { txnStatus: 'SUCCESS', amount: '149.00', utr: 'U1' } }),
  ]);
  const out = await checkExnPayStatus(CFG, 'WALLET-TEST', h.opts);
  assert.equal(out.txnStatus, 'SUCCESS');
  assert.equal(h.calls.length, 2);
});
