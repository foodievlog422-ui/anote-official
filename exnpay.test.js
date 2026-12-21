'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createExnPayOrder, checkExnPayStatus, exnPayBaseUrls } = require('./exnpay.js');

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

test('EXN Pay fallback: 429 on configured base falls back to Vercel base', async () => {
  const cfg = { apiKey: 'test-key', baseUrl: 'https://exn-pay.onrender.com' };
  const h = harness([resp(429, null), resp(200, OK)]);
  const out = await createExnPayOrder(cfg, ORDER, h.opts);
  assert.equal(out.paymentUrl, OK.result.payment_url);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[0].url, 'https://exn-pay.onrender.com/api/create-order');
  assert.equal(h.calls[1].url, 'https://exn-pay.vercel.app/api/create-order');
  assert.equal(h.calls[0].fields.order_id, 'WALLET-TEST');
  assert.equal(h.calls[1].fields.order_id, 'WALLET-TEST');
  assert.deepEqual(h.sleeps, []); // next base tried immediately, no wait
});

test('EXN Pay base chain: configured first, then Vercel, then Render, deduped', () => {
  assert.deepEqual(exnPayBaseUrls({ baseUrl: 'https://exn-pay.onrender.com/' }),
    ['https://exn-pay.onrender.com', 'https://exn-pay.vercel.app']);
  assert.deepEqual(exnPayBaseUrls({ baseUrl: 'https://exn-pay.vercel.app' }),
    ['https://exn-pay.vercel.app', 'https://exn-pay.onrender.com']);
  assert.deepEqual(exnPayBaseUrls({}),
    ['https://exn-pay.vercel.app', 'https://exn-pay.onrender.com']);
});

test('EXN Pay fallback: 5xx + network error move across bases', async () => {
  const h = harness([resp(503, null), new Error('socket hang up'), resp(200, OK)]);
  const out = await createExnPayOrder(CFG, ORDER, h.opts);
  assert.equal(out.chargedAmount, 149.07);
  assert.equal(h.calls.length, 3);
  assert.match(h.calls[2].url, /^https:\/\/exn-pay\.onrender\.com\//);
  assert.deepEqual(h.sleeps, []);
});

test('EXN Pay retry: all bases busy, Retry-After honoured capped at 10s between rounds', async () => {
  const h = harness([
    resp(429, null, { 'retry-after': '2' }),
    resp(429, null),
    resp(429, null, { 'retry-after': '120' }),
    resp(200, OK),
  ]);
  const out = await createExnPayOrder(CFG, ORDER, h.opts);
  assert.equal(out.paymentUrl, OK.result.payment_url);
  assert.equal(h.calls.length, 4);
  assert.deepEqual(h.sleeps, [10000]);
});

test('EXN Pay fallback: every base busy throws rate-limited (busy error)', async () => {
  const h = harness([resp(429, null)]);
  await assert.rejects(createExnPayOrder(CFG, ORDER, h.opts),
    (e) => e.code === 'EXNPAY_RATE_LIMITED' && e.rateLimited === true && e.httpStatus === 429);
  assert.equal(h.calls.length, 9); // 3 bases x 3 rounds, bounded
  assert.deepEqual(h.sleeps, [1500, 4000]);
});

test('EXN Pay retry: 4xx validation/auth is never retried', async () => {
  const h = harness([resp(401, { status: false, message: 'Invalid token' })]);
  await assert.rejects(createExnPayOrder(CFG, ORDER, h.opts),
    (e) => e.code === 'EXNPAY_REJECTED' && e.httpStatus === 401);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.sleeps, []);
});

test('EXN Pay status check also falls back on 429', async () => {
  const h = harness([
    resp(429, null),
    resp(200, { result: { txnStatus: 'SUCCESS', amount: '149.00', utr: 'U1' } }),
  ]);
  const out = await checkExnPayStatus(CFG, 'WALLET-TEST', h.opts);
  assert.equal(out.txnStatus, 'SUCCESS');
  assert.equal(h.calls.length, 2);
});
