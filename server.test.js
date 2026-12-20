// Run: node --test server.test.js  (or: npm test — runs logic + server)
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createServer } = require('./server.js');
const { loadConfig } = require('./config.js');
const { createMemoryStore, createSupabaseStore } = require('./store.js');
const { verifyInitData, signInitDataForTest, setupBot, buildBotReply } = require('./telegram.js');

async function withServer(overrides, fn) {
  const cfg = Object.assign(loadConfig({}), (overrides && overrides.config) || {});
  const server = createServer({
    config: cfg,
    store: (overrides && overrides.store) || createMemoryStore(overrides && overrides.seed),
    fetchImpl: overrides && overrides.fetchImpl,
    exnPayRetryDelaysMs: [0, 0],
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try { await fn(base, cfg); } finally { await new Promise((r) => server.close(r)); }
}
async function api(base, method, p, body, headers) {
  const res = await fetch(base + p, {
    method,
    headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
    body: body == null ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
function initDataFor(user, token, authDate) {
  return signInitDataForTest({
    auth_date: authDate || Math.floor(Date.now() / 1000),
    query_id: 'test-query',
    user: JSON.stringify(user),
  }, token);
}

test('health + catalog: demo mode, ANOTE OFFICIAL, payment disabled, unpriced stay unpriced', async () => {
  await withServer(null, async (base) => {
    const health = await api(base, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.mode, 'demo');
    assert.equal(health.json.paymentReady, false);
    assert.equal(health.json.botName, 'ANOTE OFFICIAL');
    const cat = await api(base, 'GET', '/api/catalog');
    assert.equal(cat.json.payment.ready, false);
    for (const id of ['ff-diamonds','ff-membership','bgmi-uc','bgmi-membership']) {
      const p = cat.json.catalog.find((x) => x.id === id);
      assert.equal(p.buyable, true, id); assert.ok(p.plans.length >= 2, id);
    }
    const premium = cat.json.catalog.find((x) => x.id === 'tg-premium');
    assert.deepEqual(premium.plans.map((p) => [p.id, p.label, p.pricePaise]), [
      ['premium-half-yearly', 'Half Yearly', 119950],
      ['premium-annual', 'Yearly', 239900],
    ]);
    for (const id of ['amazon-pay', 'flipkart']) {
      const p = cat.json.catalog.find((x) => x.id === id);
      assert.equal(p.buyable, true, id); assert.equal(p.plans.length, 1, id);
      assert.equal(p.plans[0].pricePaise, 100000, id);
    }
  });
});

test('bootstrap demo: demo user clearly marked, server prices 429 / 719.70, budget Rs.35,000', async () => {
  await withServer(null, async (base) => {
    const b = await api(base, 'GET', '/api/bootstrap');
    assert.equal(b.status, 200);
    assert.equal(b.json.mode, 'demo');
    assert.equal(b.json.user.demo, true);
    assert.equal(b.json.prices['premium-half-yearly'].payablePaise, 42900);
    assert.equal(b.json.prices['premium-annual'].payablePaise, 71970);
    assert.equal(b.json.firstPurchase.eligible, true);
    assert.equal(b.json.admin.budget.budgetPaise, 3500000);
    assert.equal(b.json.admin.budget.remainingPaise, 3500000);
  });
});

test('order lifecycle via API + delivery note required + second order full price', async () => {
  await withServer({ seed:{orders:[],wallets:{'demo-user':100000},deposits:[]} }, async (base) => {
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-annual', customerTelegram: '@buyer', deliveryTarget: '@buyer', paymentMethod:'wallet',
    });
    assert.equal(made.status, 201);
    assert.equal(made.json.order.status, 'paid');
    assert.equal(made.json.order.payablePaise, 71970);
    const id = made.json.order.id;

    const fwd = await api(base, 'GET', '/api/admin/orders/' + id + '/forward');
    assert.ok(fwd.json.text.includes('ANOTE OFFICIAL'));
    assert.ok(fwd.json.text.includes(id));

    const approved = await api(base, 'POST', '/api/admin/orders/' + id + '/approve', {});
    assert.equal(approved.status, 200);
    assert.equal(approved.json.order.status, 'approved');
    assert.equal(approved.json.order.statusLabel, 'Approved — delivery within 7 days');
    // Idempotent approve; reject after approve is refused.
    assert.equal((await api(base, 'POST', '/api/admin/orders/' + id + '/approve', {})).status, 200);
    assert.equal((await api(base, 'POST', '/api/admin/orders/' + id + '/reject', {})).status, 409);
    const noNote = await api(base, 'POST', '/api/admin/orders/' + id + '/status', { status: 'delivered' });
    assert.equal(noNote.status, 409);
    const done = await api(base, 'POST', '/api/admin/orders/' + id + '/status',
      { status: 'delivered', deliveryNote: 'Premium gifted to @buyer' });
    assert.equal(done.status, 200);
    assert.equal(done.json.order.status, 'delivered');
    assert.equal(done.json.budget.heldPaise, 167930);

    // Offer consumed: next order is full price (normal discount still 0).
    const second = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', deliveryTarget: '@buyer',
    });
    assert.equal(second.json.order.payablePaise, 119950);
    assert.equal(second.json.order.firstPurchaseApplied, false);
  });
});

test('failed payment releases budget + eligibility (server-side)', async () => {
  await withServer(null, async (base) => {
    const made = await api(base, 'POST', '/api/orders', { planId: 'premium-half-yearly', deliveryTarget: '@b' });
    const id = made.json.order.id;
    const failed = await api(base, 'POST', '/api/admin/orders/' + id + '/status', { status: 'failed' });
    assert.equal(failed.json.budget.heldPaise, 0);
    const retry = await api(base, 'POST', '/api/orders', { planId: 'premium-half-yearly', deliveryTarget: '@b' });
    assert.equal(retry.json.order.payablePaise, 42900);
    // Customer cancel also releases.
    const cancelled = await api(base, 'POST', '/api/orders/' + retry.json.order.id + '/cancel', {});
    assert.equal(cancelled.status, 200);
    const again = await api(base, 'POST', '/api/orders', { planId: 'premium-half-yearly', deliveryTarget: '@b' });
    assert.equal(again.json.order.payablePaise, 42900);
  });
});

test('order validation: missing delivery target + unknown/unpriced plan rejected', async () => {
  await withServer(null, async (base) => {
    assert.equal((await api(base, 'POST', '/api/orders', { planId: 'premium-half-yearly' })).status, 400);
    assert.equal((await api(base, 'POST', '/api/orders',
      { planId: 'amazon-pay', deliveryTarget: 'a@b.com' })).status, 400);
    assert.equal((await api(base, 'POST', '/api/orders',
      { planId: 'nope', deliveryTarget: '@b' })).status, 400);
    // Monthly plan removed: new checkout with the old plan id is refused.
    assert.equal((await api(base, 'POST', '/api/orders',
      { planId: 'premium-monthly', deliveryTarget: '@b' })).status, 400);
  });
});

test('initData verification: valid passes, tampered + stale fail', () => {
  const token = '123456:test-token';
  const good = initDataFor({ id: 111, first_name: 'A', username: 'a' }, token);
  const v = verifyInitData(good, token);
  assert.equal(v.ok, true);
  assert.equal(v.user.id, 111);
  assert.equal(verifyInitData(good.replace('111', '222'), token).ok, false);
  assert.equal(verifyInitData(good, 'wrong-token').ok, false);
  const stale = initDataFor({ id: 111 }, token, Math.floor(Date.now() / 1000) - 90000);
  assert.equal(verifyInitData(stale, token).reason, 'stale_auth_date');
});

test('telegram mode: auth required, per-user eligibility, admin restricted, budget auto-stop', async () => {
  const token = '123456:test-token';
  const cfg = {
    botToken: token,
    adminTelegramIds: ['999'],
    sponsorBudgetPaise: 260000, // Rs.2,600 — one Yearly subsidy fits, second does not
    publicUrl: 'https://example.invalid',
  };
  await withServer({ config: cfg }, async (base) => {
    assert.equal((await api(base, 'GET', '/api/bootstrap')).status, 401);
    assert.equal((await api(base, 'GET', '/api/bootstrap', null,
      { 'x-telegram-init-data': 'hash=deadbeef&auth_date=1' })).status, 401);

    const h111 = { 'x-telegram-init-data': initDataFor({ id: 111, username: 'u111' }, token) };
    const h222 = { 'x-telegram-init-data': initDataFor({ id: 222, username: 'u222' }, token) };
    const h999 = { 'x-telegram-init-data': initDataFor({ id: 999, username: 'owner' }, token) };

    const b111 = await api(base, 'GET', '/api/bootstrap', null, h111);
    assert.equal(b111.json.mode, 'telegram');
    assert.equal(b111.json.user.demo, false);
    assert.equal(b111.json.isAdmin, false);
    assert.equal(b111.json.admin, null);
    assert.equal((await api(base, 'GET', '/api/admin/orders', null, h111)).status, 403);
    assert.equal((await api(base, 'GET', '/api/admin/orders', null, h999)).status, 200);

    const o1 = await api(base, 'POST', '/api/orders',
      { planId: 'premium-annual', deliveryTarget: '@u111' }, h111);
    assert.equal(o1.json.order.payablePaise, 71970);
    assert.equal(o1.json.order.telegramUserId, '111');

    // Budget left Rs.920.70 < Yearly subsidy: user 222 gets NO 70% on Yearly,
    // but Half Yearly subsidy (Rs.770.50) still fits. Eligibility is per-user.
    const b222 = await api(base, 'GET', '/api/bootstrap', null, h222);
    assert.equal(b222.json.prices['premium-annual'].firstPurchaseApplied, false);
    assert.equal(b222.json.prices['premium-annual'].offerReason, 'budget_exhausted');
    assert.equal(b222.json.prices['premium-annual'].payablePaise, 239900);
    assert.equal(b222.json.prices['premium-half-yearly'].payablePaise, 42900);
    // User 222 cannot see user 111's orders.
    assert.equal((await api(base, 'GET', '/api/orders', null, h222)).json.orders.length, 0);
    assert.equal((await api(base, 'GET', '/api/orders', null, h111)).json.orders.length, 1);
  });
});

test('webhook deferred without BOT_TOKEN (501 BOT_DEFERRED, no Telegram call)', async () => {
  await withServer(null, async (base) => {
    const r = await api(base, 'POST', '/tg/webhook', { message: { chat: { id: 1 }, text: '/start' } });
    assert.equal(r.status, 501);
    assert.equal(r.json.error, 'BOT_DEFERRED');
  });
});

test('webhook with token: /start /orders /help replies via injected fetch, secret enforced', async () => {
  const token = '123456:test-token';
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  const cfg = { botToken: token, publicUrl: 'https://example.invalid', webhookSecret: 's3cret' };
  await withServer({ config: cfg, fetchImpl: fakeFetch }, async (base) => {
    const upd = (text) => ({ message: { chat: { id: 42 }, from: { id: 111 }, text } });
    const noSecret = await api(base, 'POST', '/tg/webhook', upd('/start'));
    assert.equal(noSecret.status, 403);
    const secret = { 'x-telegram-bot-api-secret-token': 's3cret' };
    for (const cmd of ['/start', '/orders', '/help']) {
      const r = await api(base, 'POST', '/tg/webhook', upd(cmd), secret);
      assert.equal(r.status, 200, cmd);
    }
    assert.equal(calls.length, 3);
    assert.ok(calls[0].url.endsWith('/sendMessage'));
    assert.ok(calls[0].body.text.includes('ANOTE OFFICIAL'));
    assert.equal(
      calls[0].body.reply_markup.inline_keyboard[0][0].web_app.url,
      'https://example.invalid'
    );
    assert.ok(calls[1].body.text.includes('no orders yet'));
    // No official-collaboration / badge claim in bot copy.
    for (const c of calls) {
      assert.ok(!/official collaboration|blue tick|affiliat/i.test(c.body.text), c.body.text);
    }
  });
});

test('setupBot: refuses without token/url; with fake fetch sets webhook+commands+menu', async () => {
  await assert.rejects(() => setupBot({ botToken: '', publicUrl: 'https://x.invalid' }), /BOT_TOKEN/);
  await assert.rejects(() => setupBot({ botToken: 't', publicUrl: '' }), /PUBLIC_URL/);
  const methods = [];
  const fakeFetch = async (url) => {
    methods.push(url.split('/').pop());
    return {
      ok: true, status: 200,
      json: async () => ({ ok: true, result: { username: 'AnoteOfficialBot' } }),
    };
  };
  const res = await setupBot(
    { botToken: '123:test', publicUrl: 'https://example.invalid', webhookSecret: 's' }, fakeFetch);
  assert.deepEqual(methods, ['getMe', 'setWebhook', 'setMyCommands', 'setChatMenuButton']);
  assert.equal(res.me.username, 'AnoteOfficialBot');
});

test('static Mini App: ANOTE OFFICIAL, rich multi-colour redesign, no badge/collaboration claim', async () => {
  await withServer(null, async (base) => {
    const res = await fetch(base + '/');
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.ok(html.includes('ANOTE OFFICIAL'));
    assert.ok(!/official collaboration|blue tick|verified badge/i.test(html));
    assert.equal((await fetch(base + '/server.js')).status, 404); // whitelist only
    assert.equal((await fetch(base + '/../config.js')).status, 404);
  });
  const css = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  // Deep ink base + distinct per-product colours (not 2-colour sky/white,
  // no neon glow, no royal purple/gold theme).
  assert.ok(css.includes('#0f1115'), 'deep ink base');
  for (const hex of ['#0f766e', '#e4572e', '#d97706', '#ea580c', '#2563eb']) {
    assert.ok(css.includes(hex), 'product colour ' + hex);
  }
  assert.ok(!/neon|royal/i.test(css), 'no neon/royal theme');
  assert.ok(css.includes('70%') && css.includes('Price coming soon'));
  // Direct pay per order stays; wallet deposit optional, minimum Rs.149.
  assert.ok(css.includes('No wallet top-up is needed to buy'));
  assert.ok(css.includes('Pay directly'));
  assert.ok(css.includes('Minimum wallet deposit is ₹149'));
  assert.ok(css.includes('Add money') && css.includes('Pay with wallet'));
  assert.ok(css.includes('data-deposit-preset')); // 149/299/499 chips
  assert.ok(css.includes('data-decision="approve"') || css.includes("data-decision"));
  assert.ok(css.includes('Refund pending') && css.includes('no refund API'));
  // English-only UI + OFFICIAL STORE branding + splash + artwork.
  assert.ok(css.includes('OFFICIAL STORE') && css.includes('id="splash"') && css.includes('artwork.webp'));
  assert.ok(!/karo|chahiye|jald|Wapas|bachaoge/.test(css), 'no Hinglish in Mini App UI');
  const inline = css.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inline, 'inline script present');
  assert.doesNotThrow(() => new Function(inline[1]), 'inline script parses');
});

// ---- EXN Pay integration (injected fake fetch, no real gateway) ----
const crypto = require('crypto');
function exnPayConfig(extra) {
  const cfg = loadConfig({});
  cfg.payment = Object.assign({
    apiKey: 'ep_live_test', baseUrl: 'https://exn-pay.example.invalid',
    webhookSecret: 'whsec_test', instructions: '',
  }, extra || {});
  cfg.publicUrl = 'https://anote-official.vercel.app';
  return cfg;
}
function exnPayFakeFetch(calls, behaviour) {
  return async (url, opts) => {
    const fields = Object.fromEntries(new URLSearchParams(opts.body));
    calls.push({ url, fields });
    const json = behaviour(url, fields);
    return { ok: true, status: 200, json: async () => json };
  };
}

test('EXN Pay checkout: order + payment_url + charged_amount, amount in rupees', async () => {
  const calls = [];
  const fakeFetch = exnPayFakeFetch(calls, () => ({
    status: true, message: 'Order Created Successfully',
    result: { orderId: 'EP123', payment_url: 'https://exn-pay.example.invalid/pay/EP123', amount: 429, charged_amount: 429.13 },
  }));
  await withServer({ config: exnPayConfig(), fetchImpl: fakeFetch }, async (base) => {
    const health = await api(base, 'GET', '/api/health');
    assert.equal(health.json.paymentReady, true);
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', customerTelegram: '@buyer', deliveryTarget: '@buyer',
    });
    assert.equal(made.status, 201);
    assert.equal(made.json.order.status, 'pending_payment');
    assert.equal(made.json.payment.paymentUrl, 'https://exn-pay.example.invalid/pay/EP123');
    assert.equal(made.json.payment.chargedAmount, 429.13);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith('/api/create-order'));
    assert.equal(calls[0].fields.amount, '429.00');
    assert.equal(calls[0].fields.order_id, made.json.order.id);
    assert.equal(calls[0].fields.webhook_url, 'https://anote-official.vercel.app/api/exnpay/webhook');
    assert.ok(!JSON.stringify(made.json).includes('ep_live_test'), 'key must not leak');
  });
});

test('EXN Pay checkout failure: order saved pending, clear error, retry via /pay', async () => {
  let fail = true;
  const fakeFetch = exnPayFakeFetch([], () => (fail
    ? { status: false, message: 'No active plan', result: null }
    : { status: true, result: { payment_url: 'https://exn-pay.example.invalid/pay/EP9', charged_amount: 429 } }));
  await withServer({ config: exnPayConfig(), fetchImpl: fakeFetch }, async (base) => {
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', customerTelegram: '@buyer', deliveryTarget: '@buyer',
    });
    assert.equal(made.status, 201);
    assert.equal(made.json.order.status, 'pending_payment');
    assert.ok(/could not be created/.test(made.json.paymentError));
    fail = false;
    const retry = await api(base, 'POST', '/api/orders/' + made.json.order.id + '/pay', {});
    assert.equal(retry.status, 200);
    assert.equal(retry.json.paymentUrl, 'https://exn-pay.example.invalid/pay/EP9');
  });
});

test('EXN Pay webhook: valid signature marks paid once, bad signature rejected', async () => {
  const fakeFetch = exnPayFakeFetch([], () => ({
    status: true, result: { payment_url: 'https://exn-pay.example.invalid/pay/EP1', charged_amount: 719.70 },
  }));
  await withServer({ config: exnPayConfig(), fetchImpl: fakeFetch }, async (base) => {
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-annual', customerTelegram: '@buyer', deliveryTarget: '@buyer',
    });
    const id = made.json.order.id;
    const raw = new URLSearchParams({
      order_id: id, status: 'SUCCESS', amount: '719.70', utr: 'UTR123', customer_mobile: '',
    }).toString();
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = 'sha256=' + crypto.createHmac('sha256', 'whsec_test').update(ts + '.' + raw).digest('hex');
    const bad = await fetch(base + '/api/exnpay/webhook', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded',
        'x-exnpay-timestamp': ts, 'x-exnpay-signature': 'sha256=deadbeef' }, body: raw,
    });
    assert.equal(bad.status, 401);
    for (let i = 0; i < 2; i++) { // idempotent on redelivery
      const ok = await fetch(base + '/api/exnpay/webhook', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded',
          'x-exnpay-timestamp': ts, 'x-exnpay-signature': sig }, body: raw,
      });
      assert.equal(ok.status, 200);
      assert.equal(await ok.text(), 'OK');
    }
    const orders = await api(base, 'GET', '/api/orders');
    assert.equal(orders.json.orders[0].status, 'paid');
    assert.equal(orders.json.orders[0].payment.utr, 'UTR123');
    const boot = await api(base, 'GET', '/api/bootstrap');
    assert.equal(boot.json.firstPurchase.eligible, false, 'first purchase consumed on paid');
  });
});

test('EXN Pay status poll: SUCCESS pays, FAILURE releases eligibility', async () => {
  let verdict = 'PENDING';
  const fakeFetch = exnPayFakeFetch([], (url) => (url.endsWith('/api/create-order')
    ? { status: true, result: { payment_url: 'https://exn-pay.example.invalid/pay/EP2', charged_amount: 429 } }
    : { status: 'COMPLETED', result: { txnStatus: verdict, amount: '429.00', utr: 'UTR9' } }));
  await withServer({ config: exnPayConfig(), fetchImpl: fakeFetch }, async (base) => {
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', customerTelegram: '@buyer', deliveryTarget: '@buyer',
    });
    const id = made.json.order.id;
    let r = await api(base, 'POST', '/api/orders/' + id + '/payment-status', {});
    assert.equal(r.json.txnStatus, 'PENDING');
    assert.equal(r.json.order.status, 'pending_payment');
    verdict = 'FAILURE';
    r = await api(base, 'POST', '/api/orders/' + id + '/payment-status', {});
    assert.equal(r.json.order.status, 'failed');
    const boot = await api(base, 'GET', '/api/bootstrap');
    assert.equal(boot.json.firstPurchase.eligible, true, 'failed payment keeps eligibility');
  });
});

test('payment gating: no API key -> paymentReady false, /pay 501', async () => {
  await withServer(null, async (base) => {
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', customerTelegram: '@buyer', deliveryTarget: '@buyer',
    });
    assert.equal(made.json.payment.ready, false);
    const pay = await api(base, 'POST', '/api/orders/' + made.json.order.id + '/pay', {});
    assert.equal(pay.status, 501);
  });
});

test('admin approve/reject API: only paid, reject releases + refundPending', async () => {
  await withServer({ seed:{orders:[],wallets:{'demo-user':100000},deposits:[]} }, async (base) => {
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', customerTelegram: '@buyer', deliveryTarget: '@buyer',
    });
    const id = made.json.order.id;
    // Cannot decide before payment.
    assert.equal((await api(base, 'POST', '/api/admin/orders/' + id + '/approve', {})).status, 409);
    assert.equal((await api(base, 'POST', '/api/admin/orders/' + id + '/reject', {})).status, 409);
    assert.equal((await api(base, 'POST', '/api/orders/' + id + '/pay-wallet', {})).status, 200);
    const rejected = await api(base, 'POST', '/api/admin/orders/' + id + '/reject', {});
    assert.equal(rejected.status, 200);
    assert.equal(rejected.json.order.status, 'rejected');
    assert.equal(rejected.json.order.statusLabel, 'Rejected');
    assert.equal(rejected.json.order.refundPending, false); // wallet auto-refund
    assert.equal(rejected.json.budget.heldPaise, 0);
    // Idempotent reject; approve after reject refused; eligibility restored.
    assert.equal((await api(base, 'POST', '/api/admin/orders/' + id + '/reject', {})).status, 200);
    assert.equal((await api(base, 'POST', '/api/admin/orders/' + id + '/approve', {})).status, 409);
    const boot = await api(base, 'GET', '/api/bootstrap');
    assert.equal(boot.json.firstPurchase.eligible, true);
    assert.equal(boot.json.orders[0].statusLabel, 'Rejected');
    assert.equal((await api(base, 'POST', '/api/admin/orders/NOPE/approve', {})).status, 404);
  });
});

test('bot /orders shows approved/rejected wording in English', () => {
  const reply = buildBotReply(
    { message: { chat: { id: 1 }, from: { id: 111 }, text: '/orders' } },
    { botName: 'ANOTE OFFICIAL', publicUrl: 'https://example.invalid',
      ordersForUser: () => [
        { id: 'GS-1', productName: 'Telegram Premium', planLabel: 'Monthly', status: 'approved' },
        { id: 'GS-2', productName: 'Telegram Premium', planLabel: 'Annual', status: 'rejected' },
      ] });
  assert.ok(reply.text.includes('Approved — delivery within 7 days'));
  assert.ok(reply.text.includes('Rejected'));
});

// ---- Wallet deposit (min Rs.149) + wallet payment ----
function walletFakeFetch(calls, verdictRef) {
  const amounts = {};
  return exnPayFakeFetch(calls, (url, fields) => {
    if (url.endsWith('/api/create-order')) {
      amounts[fields.order_id] = fields.amount;
      return { status: true, result: {
        orderId: 'EP-' + fields.order_id,
        payment_url: 'https://exn-pay.example.invalid/pay/' + fields.order_id,
        charged_amount: Number(fields.amount) + 0.07,
      } };
    }
    return { status: 'COMPLETED', result: {
      txnStatus: verdictRef.value, amount: amounts[fields.order_id] || '149.00', utr: 'UTRW',
    } };
  });
}
function signedWebhook(base, fields) {
  const raw = new URLSearchParams(fields).toString();
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = 'sha256=' + crypto.createHmac('sha256', 'whsec_test').update(ts + '.' + raw).digest('hex');
  return fetch(base + '/api/exnpay/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded',
      'x-exnpay-timestamp': ts, 'x-exnpay-signature': sig },
    body: raw,
  });
}

test('wallet deposit API: below Rs.149 rejected, Rs.149 creates EXN Pay page', async () => {
  const calls = [];
  const verdict = { value: 'PENDING' };
  await withServer({ config: exnPayConfig(), fetchImpl: walletFakeFetch(calls, verdict) }, async (base) => {
    const low = await api(base, 'POST', '/api/wallet/deposit', { amountPaise: 14899 });
    assert.equal(low.status, 400);
    assert.equal(low.json.message, 'Minimum wallet deposit is ₹149');
    const lowRupees = await api(base, 'POST', '/api/wallet/deposit', { amountRupees: 100 });
    assert.equal(lowRupees.status, 400);
    const ok = await api(base, 'POST', '/api/wallet/deposit', { amountPaise: 14900 });
    assert.equal(ok.status, 201);
    assert.ok(ok.json.deposit.id.startsWith('WALLET-'));
    assert.equal(ok.json.deposit.status, 'pending');
    assert.ok(ok.json.paymentUrl.includes(ok.json.deposit.id));
    assert.equal(ok.json.chargedAmount, 149.07);
    assert.equal(calls[0].fields.amount, '149.00');
    assert.equal(calls[0].fields.order_id, ok.json.deposit.id);
    const boot = await api(base, 'GET', '/api/bootstrap');
    assert.equal(boot.json.wallet.balancePaise, 0, 'no credit before payment');
    assert.equal(boot.json.wallet.minDepositPaise, 14900);
    assert.equal(boot.json.wallet.deposits.length, 1);
  });
});

test('wallet deposit webhook + poll: credit exactly once, FAILURE no credit', async () => {
  const verdict = { value: 'PENDING' };
  await withServer({ config: exnPayConfig(), fetchImpl: walletFakeFetch([], verdict) }, async (base) => {
    const dep = await api(base, 'POST', '/api/wallet/deposit', { amountRupees: 149 });
    const depId = dep.json.deposit.id;
    for (let i = 0; i < 2; i++) { // webhook redelivery must not double-credit
      const res = await signedWebhook(base, {
        order_id: depId, status: 'SUCCESS', amount: '149.00', utr: 'UTRW1', customer_mobile: '',
      });
      assert.equal(res.status, 200);
    }
    let wallet = (await api(base, 'GET', '/api/wallet')).json.wallet;
    assert.equal(wallet.balancePaise, 14900);
    assert.equal(wallet.deposits[0].status, 'credited');
    verdict.value = 'SUCCESS'; // poll after credit also no-op
    const poll = await api(base, 'POST', '/api/wallet/deposits/' + depId + '/status', {});
    assert.equal(poll.json.wallet.balancePaise, 14900);

    const dep2 = await api(base, 'POST', '/api/wallet/deposit', { amountRupees: 299 });
    verdict.value = 'FAILURE';
    const failed = await api(base, 'POST', '/api/wallet/deposits/' + dep2.json.deposit.id + '/status', {});
    assert.equal(failed.json.deposit.status, 'failed');
    wallet = (await api(base, 'GET', '/api/wallet')).json.wallet;
    assert.equal(wallet.balancePaise, 14900, 'failed deposit adds nothing');
  });
});

test('minimum order Rs.369 via API: small pack blocked, voucher clamped', async () => {
  await withServer({ config: exnPayConfig(), fetchImpl: walletFakeFetch([], { value: 'PENDING' }) }, async (base) => {
    const small = await api(base, 'POST', '/api/orders', {
      planId: 'ff-100', deliveryTarget: '123456789 India',
    });
    assert.equal(small.status, 400);
    assert.equal(small.json.message,
      'Minimum order amount is ₹369 — please choose a bigger pack');
    const boot = await api(base, 'GET', '/api/bootstrap');
    assert.equal(boot.json.prices['premium-half-yearly'].payablePaise, 42900);
    assert.equal(boot.json.prices['ff-100'].belowOrderMinimum, true);
    const voucher = await api(base, 'POST', '/api/orders', {
      planId: 'amazon-1000', deliveryTarget: 'buyer@example.com',
    });
    assert.equal(voucher.status, 201);
    assert.equal(voucher.json.order.payablePaise, 36900);
  });
});

test('wallet deposit dedupe + busy error: repeat Add money reuses pending deposit', async () => {
  let createCalls = 0;
  const busyFetch = async (url, opts) => {
    if (url.endsWith('/api/create-order')) {
      createCalls++;
      // Plain-text 429 like EXN Pay /health returned on 2026-12-20.
      return { status: 429, headers: { get: () => null },
        json: async () => { throw new Error('not json'); } };
    }
    return { status: 200, headers: { get: () => null },
      json: async () => ({ result: { txnStatus: 'PENDING' } }) };
  };
  await withServer({ config: exnPayConfig(), fetchImpl: busyFetch }, async (base) => {
    const first = await api(base, 'POST', '/api/wallet/deposit', { amountRupees: 149 });
    assert.equal(first.status, 201);
    assert.match(first.json.paymentError,
      /Payment service is busy — please wait a minute and tap Pay now in the Wallet tab/);
    const second = await api(base, 'POST', '/api/wallet/deposit', { amountRupees: 149 });
    assert.equal(second.status, 200);
    assert.equal(second.json.reused, true);
    assert.equal(second.json.deposit.id, first.json.deposit.id);
    const wallet = (await api(base, 'GET', '/api/wallet')).json.wallet;
    assert.equal(wallet.deposits.length, 1, 'no duplicate pending deposits');
    assert.ok(createCalls >= 6, 'each attempt retried twice before giving up');
  });
});

test('wallet deposit expiry via API: old pending expires, Pay now explains', async () => {
  const old = { id: 'WALLET-OLD1', telegramUserId: 'demo-user', amountPaise: 14900,
    status: 'pending', at: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
    creditedAt: null, payment: null, utr: '' };
  await withServer({ config: exnPayConfig(), fetchImpl: walletFakeFetch([], { value: 'PENDING' }),
    seed: { orders: [], wallets: {}, deposits: [old] } }, async (base) => {
    const wallet = (await api(base, 'GET', '/api/wallet')).json.wallet;
    assert.equal(wallet.deposits[0].status, 'expired');
    const pay = await api(base, 'POST', '/api/wallet/deposits/WALLET-OLD1/pay', {});
    assert.equal(pay.status, 409);
    assert.match(pay.json.message, /expired because it was not paid in 30 minutes/);
    // Adding money again creates a fresh deposit instead of reusing expired.
    const fresh = await api(base, 'POST', '/api/wallet/deposit', { amountRupees: 149 });
    assert.equal(fresh.status, 201);
    assert.notEqual(fresh.json.deposit.id, 'WALLET-OLD1');
  });
});

test('wallet checkout: pay with wallet deducts; insufficient creates no order; direct pay still works', async () => {
  const verdict = { value: 'SUCCESS' };
  await withServer({ config: exnPayConfig(), fetchImpl: walletFakeFetch([], verdict) }, async (base) => {
    // Insufficient first: annual 719.70 with empty wallet.
    const poor = await api(base, 'POST', '/api/orders', {
      planId: 'premium-annual', deliveryTarget: '@buyer', paymentMethod: 'wallet',
    });
    assert.equal(poor.status, 400);
    assert.equal(poor.json.error, 'INSUFFICIENT_WALLET');
    assert.equal(poor.json.shortfallPaise, 71970);
    assert.equal((await api(base, 'GET', '/api/orders')).json.orders.length, 0, 'no order created');

    // Deposit 499 and credit via poll, then wallet-pay half yearly 429.
    const dep = await api(base, 'POST', '/api/wallet/deposit', { amountRupees: 499 });
    await api(base, 'POST', '/api/wallet/deposits/' + dep.json.deposit.id + '/status', {});
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', deliveryTarget: '@buyer', paymentMethod: 'wallet',
    });
    assert.equal(made.status, 201);
    assert.equal(made.json.order.status, 'paid');
    assert.equal(made.json.order.paymentMethod, 'wallet');
    assert.equal(made.json.order.statusLabel, 'Paid — awaiting approval');
    assert.equal(made.json.wallet.balancePaise, 49900 - 42900);

    // Direct EXN Pay still available for the next order.
    const direct = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', deliveryTarget: '@buyer',
    });
    assert.equal(direct.status, 201);
    assert.equal(direct.json.order.status, 'pending_payment');
    assert.ok(direct.json.payment.paymentUrl);
    // Pending order can also be wallet-paid from Orders tab if balance covers
    // it — here balance 139.15 < full price 1,199.50, so it must refuse cleanly.
    const refuse = await api(base, 'POST', '/api/orders/' + direct.json.order.id + '/pay-wallet', {});
    assert.equal(refuse.status, 400);
    assert.equal(refuse.json.error, 'INSUFFICIENT_WALLET');
  });
});

test('reject wallet-paid order: balance auto-refunded, refundPending false; EXN Pay reject stays manual', async () => {
  const verdict = { value: 'SUCCESS' };
  await withServer({ config: exnPayConfig(), fetchImpl: walletFakeFetch([], verdict) }, async (base) => {
    const dep = await api(base, 'POST', '/api/wallet/deposit', { amountRupees: 499 });
    await api(base, 'POST', '/api/wallet/deposits/' + dep.json.deposit.id + '/status', {});
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', deliveryTarget: '@buyer', paymentMethod: 'wallet',
    });
    const rejected = await api(base, 'POST', '/api/admin/orders/' + made.json.order.id + '/reject', {});
    assert.equal(rejected.status, 200);
    assert.equal(rejected.json.order.status, 'rejected');
    assert.equal(rejected.json.order.paymentMethod, 'wallet');
    assert.equal(rejected.json.order.walletRefunded, true);
    assert.equal(rejected.json.order.refundPending, false);
    const wallet = (await api(base, 'GET', '/api/wallet')).json.wallet;
    assert.equal(wallet.balancePaise, 49900, 'full amount back in wallet');
    const boot = await api(base, 'GET', '/api/bootstrap');
    assert.equal(boot.json.firstPurchase.eligible, true, 'eligibility restored');

    // EXN-Pay-paid reject: manual refund pending, wallet untouched.
    const direct = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', deliveryTarget: '@buyer',
    });
    await signedWebhook(base, {
      order_id: direct.json.order.id, status: 'SUCCESS', amount: '429.00', utr: 'UTRD', customer_mobile: '',
    });
    const orders = (await api(base, 'GET', '/api/orders')).json.orders;
    assert.equal(orders.find((o) => o.id === direct.json.order.id).paymentMethod, 'exnpay');
    const rej2 = await api(base, 'POST', '/api/admin/orders/' + direct.json.order.id + '/reject', {});
    assert.equal(rej2.json.order.refundPending, true);
    assert.equal((await api(base, 'GET', '/api/wallet')).json.wallet.balancePaise, 49900);
  });
});

test('unpaid order: not in admin, admin cannot mark paid/approve/deliver, customer cancel', async () => {
  await withServer(null, async (base) => {
    const made=await api(base,'POST','/api/orders',{planId:'ff-1060',deliveryTarget:'123456789 · India'});
    assert.equal(made.json.order.status,'pending_payment');
    assert.equal(made.json.order.payablePaise,36900);
    const id=made.json.order.id;
    const admin=await api(base,'GET','/api/admin/orders');
    assert.equal(admin.json.orders.some(o=>o.id===id),false);
    const boot=await api(base,'GET','/api/bootstrap');
    assert.equal(boot.json.admin.orders.some(o=>o.id===id),false);
    assert.equal(boot.json.orders[0].statusLabel,'Payment pending — order not placed yet');
    assert.equal(boot.json.orders[0].placed,false);
    assert.equal((await api(base,'POST','/api/admin/orders/'+id+'/status',{status:'paid'})).status,409);
    assert.equal((await api(base,'POST','/api/admin/orders/'+id+'/approve',{})).status,409);
    assert.equal((await api(base,'POST','/api/admin/orders/'+id+'/status',{status:'delivered',deliveryNote:'done'})).status,409);
    assert.equal((await api(base,'POST','/api/orders/'+id+'/cancel',{})).status,200);
  });
});
test('bot /id replies numeric Telegram ID in English', () => {
  const r=buildBotReply({message:{chat:{id:9},from:{id:424242},text:'/id'}},{botName:'ANOTE OFFICIAL'});
  assert.ok(r.text.includes('Your Telegram ID is: 424242'));
});

test('Amazon/Flipkart voucher checkout Rs.369 minimum; code visible only after delivered', async () => {
  const seed = { orders: [], wallets: { 'demo-user': 100000 }, deposits: [] };
  await withServer({ seed }, async (base) => {
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'amazon-1000', deliveryTarget: 'buyer@example.com', paymentMethod: 'wallet',
    });
    assert.equal(made.status, 201);
    assert.equal(made.json.order.payablePaise, 36900);
    assert.equal(made.json.order.discountPaise, 63100);
    assert.equal(made.json.order.status, 'paid');
    const id = made.json.order.id;
    assert.equal((await api(base, 'POST', '/api/admin/orders/' + id + '/approve', {})).status, 200);
    let mine = (await api(base, 'GET', '/api/orders')).json.orders.find((o) => o.id === id);
    assert.equal(mine.deliveryNote, '');
    assert.equal((await api(base, 'POST', '/api/admin/orders/' + id + '/status',
      { status: 'delivered' })).status, 409);
    const done = await api(base, 'POST', '/api/admin/orders/' + id + '/status',
      { status: 'delivered', deliveryNote: 'Voucher code: TEST-CODE-1000' });
    assert.equal(done.status, 200);
    mine = (await api(base, 'GET', '/api/orders')).json.orders.find((o) => o.id === id);
    assert.ok(mine.deliveryNote.includes('TEST-CODE-1000'));
    // Repeat purchase (first used): Flipkart at normal Rs.1,000.
    const repeat = await api(base, 'POST', '/api/orders', {
      planId: 'flipkart-1000', deliveryTarget: '@buyer',
    });
    assert.equal(repeat.json.order.payablePaise, 100000);
    assert.equal(repeat.json.order.discountPaise, 0);
  });
  await withServer(null, async (base) => {
    const first = await api(base, 'POST', '/api/orders', {
      planId: 'flipkart-1000', deliveryTarget: '@buyer',
    });
    assert.equal(first.json.order.payablePaise, 36900);
    assert.equal(first.json.order.discountPaise, 63100);
  });
});

// ---- Persistent store: health fields, fail-closed, Supabase recycle ----
// Fake PostgREST (same semantics as store.test.js) — no real network.
function fakePostgrest() {
  let row = null;
  const respond = (status, body) => ({
    ok: status >= 200 && status < 300, status,
    text: async () => (body == null ? '' : JSON.stringify(body)),
  });
  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    if (opts.method === 'GET') return respond(200, row ? [row] : []);
    if (opts.method === 'POST') {
      if (row) return respond(409, { code: '23505', message: 'duplicate key' });
      row = JSON.parse(opts.body);
      return respond(201, [row]);
    }
    if (opts.method === 'PATCH') {
      const want = Number((u.searchParams.get('version') || '').replace('eq.', ''));
      if (!row || row.version !== want) return respond(200, []);
      row = { ...row, ...JSON.parse(opts.body) };
      return respond(200, [row]);
    }
    return respond(405, { message: 'method not allowed' });
  };
  return { fetchImpl, row: () => row };
}
const supabaseStoreFor = (fake) => createSupabaseStore({
  url: 'https://proj.example.supabase.co',
  serviceRoleKey: 'service-role-test-key',
  fetchImpl: fake.fetchImpl,
});

test('health reports storeKind + persistent (memory = not persistent)', async () => {
  await withServer(null, async (base) => {
    const health = await api(base, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.storeKind, 'memory');
    assert.equal(health.json.persistent, false);
    const deep = await api(base, 'GET', '/api/health?deep=1');
    assert.equal(deep.json.storeOk, true);
    const summary = await api(base, 'GET', '/api/admin/summary');
    assert.equal(summary.json.storeKind, 'memory');
    assert.equal(summary.json.persistent, false);
  });
});

test('fail closed: production Vercel + payment ready + ephemeral store = 503', async () => {
  const cfg = exnPayConfig();
  cfg.isVercel = true; cfg.vercelEnv = 'production';
  await withServer({ config: cfg }, async (base) => { // memory store
    const health = await api(base, 'GET', '/api/health');
    assert.equal(health.status, 503);
    assert.equal(health.json.ok, false);
    assert.equal(health.json.error, 'STORE_NOT_PERSISTENT');
    assert.equal(health.json.paymentReady, true);
    assert.equal(health.json.persistent, false);
    for (const [method, p, body] of [
      ['GET', '/api/bootstrap', null],
      ['GET', '/api/orders', null],
      ['GET', '/api/wallet', null],
      ['POST', '/api/orders', { planId: 'premium-half-yearly', deliveryTarget: '@b' }],
      ['POST', '/api/wallet/deposit', { amountPaise: 14900 }],
      ['POST', '/api/exnpay/webhook', {}],
      ['POST', '/tg/webhook', { message: { chat: { id: 1 }, text: '/start' } }],
    ]) {
      const r = await api(base, method, p, body);
      assert.equal(r.status, 503, method + ' ' + p);
      assert.equal(r.json.error, 'STORE_NOT_PERSISTENT', method + ' ' + p);
    }
    // Static Mini App + catalog stay up so the problem is visible.
    assert.equal((await fetch(base + '/')).status, 200);
    assert.equal((await api(base, 'GET', '/api/catalog')).status, 200);
  });
  // Preview deploy and payment-off production are NOT blocked.
  const preview = exnPayConfig();
  preview.isVercel = true; preview.vercelEnv = 'preview';
  await withServer({ config: preview, fetchImpl: walletFakeFetch([], { value: 'PENDING' }) }, async (base) => {
    assert.equal((await api(base, 'GET', '/api/health')).status, 200);
    assert.equal((await api(base, 'GET', '/api/bootstrap')).status, 200);
  });
  const noPay = loadConfig({});
  noPay.isVercel = true; noPay.vercelEnv = 'production';
  await withServer({ config: noPay }, async (base) => {
    const health = await api(base, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.paymentReady, false);
    assert.equal(health.json.persistent, false);
    assert.equal((await api(base, 'GET', '/api/bootstrap')).status, 200);
  });
});

test('supabase store in production: deposit survives a simulated recycle', async () => {
  const fake = fakePostgrest();
  const verdict = { value: 'PENDING' };
  const cfg = exnPayConfig();
  cfg.isVercel = true; cfg.vercelEnv = 'production';
  await withServer({
    config: cfg, store: supabaseStoreFor(fake),
    fetchImpl: walletFakeFetch([], verdict),
  }, async (base) => {
    const health = await api(base, 'GET', '/api/health?deep=1');
    assert.equal(health.status, 200);
    assert.equal(health.json.storeKind, 'supabase');
    assert.equal(health.json.persistent, true);
    assert.equal(health.json.storeOk, true);
    const dep = await api(base, 'POST', '/api/wallet/deposit', { amountRupees: 149 });
    assert.equal(dep.status, 201);
    const res = await signedWebhook(base, {
      order_id: dep.json.deposit.id, status: 'SUCCESS',
      amount: '149.00', utr: 'UTRS', customer_mobile: '',
    });
    assert.equal(res.status, 200);
    assert.equal((await api(base, 'GET', '/api/wallet')).json.wallet.balancePaise, 14900);
  });
  // New server + new store instance over the same DB = Vercel recycle.
  // Balance and deposit history must still be there.
  await withServer({
    config: cfg, store: supabaseStoreFor(fake),
    fetchImpl: walletFakeFetch([], verdict),
  }, async (base) => {
    const wallet = (await api(base, 'GET', '/api/wallet')).json.wallet;
    assert.equal(wallet.balancePaise, 14900);
    assert.equal(wallet.deposits.length, 1);
    assert.equal(wallet.deposits[0].status, 'credited');
    // Concurrent checkouts in one instance serialize: both orders land.
    const [o1, o2] = await Promise.all([
      api(base, 'POST', '/api/orders', { planId: 'premium-half-yearly', deliveryTarget: '@a' }),
      api(base, 'POST', '/api/orders', { planId: 'premium-half-yearly', deliveryTarget: '@b' }),
    ]);
    assert.equal(o1.status, 201);
    assert.equal(o2.status, 201);
    assert.notEqual(o1.json.order.id, o2.json.order.id);
    assert.equal((await api(base, 'GET', '/api/orders')).json.orders.length, 2);
  });
  assert.ok(fake.row().version > 1);
});

test('deep health: unreachable store = 503 storeOk false, plain health still reports kind', async () => {
  const broken = createSupabaseStore({
    url: 'https://proj.example.supabase.co', serviceRoleKey: 'k',
    fetchImpl: async () => ({
      ok: false, status: 404,
      text: async () => JSON.stringify({ code: 'PGRST205', message: 'table not found' }),
    }),
  });
  await withServer({ store: broken }, async (base) => {
    const plain = await api(base, 'GET', '/api/health');
    assert.equal(plain.status, 200);
    assert.equal(plain.json.storeKind, 'supabase');
    assert.equal(plain.json.persistent, true);
    const deep = await api(base, 'GET', '/api/health?deep=1');
    assert.equal(deep.status, 503);
    assert.equal(deep.json.storeOk, false);
    assert.equal(deep.json.error, 'STORE_UNAVAILABLE');
    assert.ok(!JSON.stringify(deep.json).includes('table not found'));
  });
});

test('old Monthly order history still displays in Orders/Admin after plan removal', async () => {
  const old = { id:'GS-OLD1', planId:'premium-monthly', productId:'tg-premium',
    productName:'Telegram Premium', planLabel:'Monthly', period:'month',
    basePaise:31900, discountPercent:70, discountPaise:22330, payablePaise:9570,
    firstPurchaseApplied:true, status:'approved', at:'2026-12-20T07:03:55.000Z',
    telegramUserId:'demo-user', customerTelegram:'@buyer', deliveryTarget:'@buyer',
    deliveryNote:'', paymentMethod:'wallet', walletRefunded:false,
    statusHistory:[{status:'pending_payment',at:'2026-12-20T07:03:55.000Z'}] };
  await withServer({ seed:{orders:[old],wallets:{},deposits:[]} }, async (base) => {
    const boot = await api(base, 'GET', '/api/bootstrap');
    assert.equal(boot.json.orders[0].planLabel, 'Monthly');
    assert.equal(boot.json.orders[0].payablePaise, 9570);
    assert.equal(boot.json.orders[0].statusLabel, 'Approved — delivery within 7 days');
    assert.equal(boot.json.admin.orders[0].planLabel, 'Monthly');
    assert.equal(boot.json.prices['premium-monthly'], undefined);
    assert.equal(boot.json.prices['premium-half-yearly'].payablePaise, 119950);
  });
});

test('paid order alerts admin on Telegram; alert failure never fails payment', async () => {
  const token = '123456:test-token';
  const calls = [];
  let failAlert = false;
  const fakeFetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    if (failAlert) throw new Error('telegram down');
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  const cfg = { botToken: token, adminTelegramIds: ['999'],
    publicUrl: 'https://example.invalid' };
  const seed = { orders: [], wallets: { '111': 200000 }, deposits: [] };
  await withServer({ config: cfg, fetchImpl: fakeFetch, seed }, async (base) => {
    const h111 = { 'x-telegram-init-data': initDataFor({ id: 111, username: 'u111' }, token) };
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-annual', customerTelegram: '@u111',
      deliveryTarget: '@u111', paymentMethod: 'wallet',
    }, h111);
    assert.equal(made.status, 201);
    assert.equal(made.json.order.status, 'paid');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith('/sendMessage'));
    assert.equal(calls[0].body.chat_id, '999');
    assert.ok(calls[0].body.text.includes(made.json.order.id));
    assert.ok(calls[0].body.text.includes('Rs.719.70'));
    assert.ok(calls[0].body.text.includes('Admin tab'));
    // Telegram down: a second paid order still succeeds.
    failAlert = true;
    const second = await api(base, 'POST', '/api/orders', {
      planId: 'premium-half-yearly', deliveryTarget: '@u111', paymentMethod: 'wallet',
    }, h111);
    assert.equal(second.status, 201);
    assert.equal(second.json.order.status, 'paid');
  });
});


test('one-time broadcast trigger: known customers only, admin excluded, repeat does not resend', async () => {
  const token = '123456:test-token';
  const calls = [];
  const fakeFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    if (String(body.chat_id) === '222') {
      return { ok: false, status: 403,
        json: async () => ({ ok: false, description: 'bot was blocked by the user' }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  const seed = {
    orders: [{ telegramUserId: '111' }, { telegramUserId: '999' }],
    wallets: { '222': 100 },
    deposits: [{ telegramUserId: '333' }],
    specialOffers: { '444': { percent: 85 } },
  };
  await withServer({ config: { botToken: token, adminTelegramIds: ['999'] },
    seed, fetchImpl: fakeFetch }, async (base) => {
    const r = await api(base, 'POST', '/api/internal/broadcast-f0bcc6b1813321661a9e8b89', {});
    assert.equal(r.status, 200);
    assert.deepEqual(
      { total: r.json.total, sent: r.json.sent, failed: r.json.failed },
      { total: 4, sent: 3, failed: 1 });
    assert.equal(calls.length, 4);
    assert.ok(!calls.some((c) => String(c.chat_id) === '999'), 'admin excluded');
    for (const c of calls) {
      assert.equal(c.text, 'Hello! Due to a server problem, some prices were showing incorrectly in our store. The issue is now fixed and all prices are correct. You can place your order now. Thank you for your patience. \u2014 ANOTE OFFICIAL');
    }
    const again = await api(base, 'POST', '/api/internal/broadcast-f0bcc6b1813321661a9e8b89', {});
    assert.equal(again.json.granted, false);
    assert.equal(calls.length, 4, 'repeat call resends nothing');
  });
});
