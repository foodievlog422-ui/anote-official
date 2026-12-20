// Run: node --test server.test.js  (or: npm test — runs logic + server)
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createServer } = require('./server.js');
const { loadConfig } = require('./config.js');
const { createMemoryStore } = require('./store.js');
const { verifyInitData, signInitDataForTest, setupBot } = require('./telegram.js');

async function withServer(overrides, fn) {
  const cfg = Object.assign(loadConfig({}), (overrides && overrides.config) || {});
  const server = createServer({
    config: cfg,
    store: createMemoryStore(),
    fetchImpl: overrides && overrides.fetchImpl,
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
    for (const id of ['ff-diamonds', 'bgmi-uc', 'amazon-pay', 'flipkart']) {
      const p = cat.json.catalog.find((x) => x.id === id);
      assert.equal(p.buyable, false, id);
      assert.equal(p.plans.length, 0, id);
    }
  });
});

test('bootstrap demo: demo user clearly marked, server prices 95.70 / 719.70, budget Rs.35,000', async () => {
  await withServer(null, async (base) => {
    const b = await api(base, 'GET', '/api/bootstrap');
    assert.equal(b.status, 200);
    assert.equal(b.json.mode, 'demo');
    assert.equal(b.json.user.demo, true);
    assert.equal(b.json.prices['premium-monthly'].payablePaise, 9570);
    assert.equal(b.json.prices['premium-annual'].payablePaise, 71970);
    assert.equal(b.json.firstPurchase.eligible, true);
    assert.equal(b.json.admin.budget.budgetPaise, 3500000);
    assert.equal(b.json.admin.budget.remainingPaise, 3500000);
  });
});

test('order lifecycle via API + delivery note required + second order full price', async () => {
  await withServer(null, async (base) => {
    const made = await api(base, 'POST', '/api/orders', {
      planId: 'premium-annual', customerTelegram: '@buyer', deliveryTarget: '@buyer',
    });
    assert.equal(made.status, 201);
    assert.equal(made.json.order.status, 'pending_payment');
    assert.equal(made.json.order.payablePaise, 71970);
    assert.equal(made.json.payment.ready, false);
    const id = made.json.order.id;

    const fwd = await api(base, 'GET', '/api/admin/orders/' + id + '/forward');
    assert.ok(fwd.json.text.includes('ANOTE OFFICIAL'));
    assert.ok(fwd.json.text.includes(id));

    assert.equal((await api(base, 'POST', '/api/admin/orders/' + id + '/status', { status: 'paid' })).status, 200);
    assert.equal((await api(base, 'POST', '/api/admin/orders/' + id + '/status', { status: 'sent_to_team' })).status, 200);
    const noNote = await api(base, 'POST', '/api/admin/orders/' + id + '/status', { status: 'delivered' });
    assert.equal(noNote.status, 409);
    const done = await api(base, 'POST', '/api/admin/orders/' + id + '/status',
      { status: 'delivered', deliveryNote: 'Premium gifted to @buyer' });
    assert.equal(done.status, 200);
    assert.equal(done.json.order.status, 'delivered');
    assert.equal(done.json.budget.heldPaise, 167930);

    // Offer consumed: next order is full price (normal discount still 0).
    const second = await api(base, 'POST', '/api/orders', {
      planId: 'premium-monthly', deliveryTarget: '@buyer',
    });
    assert.equal(second.json.order.payablePaise, 31900);
    assert.equal(second.json.order.firstPurchaseApplied, false);
  });
});

test('failed payment releases budget + eligibility (server-side)', async () => {
  await withServer(null, async (base) => {
    const made = await api(base, 'POST', '/api/orders', { planId: 'premium-monthly', deliveryTarget: '@b' });
    const id = made.json.order.id;
    const failed = await api(base, 'POST', '/api/admin/orders/' + id + '/status', { status: 'failed' });
    assert.equal(failed.json.budget.heldPaise, 0);
    const retry = await api(base, 'POST', '/api/orders', { planId: 'premium-monthly', deliveryTarget: '@b' });
    assert.equal(retry.json.order.payablePaise, 9570);
    // Customer cancel also releases.
    const cancelled = await api(base, 'POST', '/api/orders/' + retry.json.order.id + '/cancel', {});
    assert.equal(cancelled.status, 200);
    const again = await api(base, 'POST', '/api/orders', { planId: 'premium-monthly', deliveryTarget: '@b' });
    assert.equal(again.json.order.payablePaise, 9570);
  });
});

test('order validation: missing delivery target + unknown/unpriced plan rejected', async () => {
  await withServer(null, async (base) => {
    assert.equal((await api(base, 'POST', '/api/orders', { planId: 'premium-monthly' })).status, 400);
    assert.equal((await api(base, 'POST', '/api/orders',
      { planId: 'ff-diamonds', deliveryTarget: '12345' })).status, 400);
    assert.equal((await api(base, 'POST', '/api/orders',
      { planId: 'nope', deliveryTarget: '@b' })).status, 400);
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
    sponsorBudgetPaise: 200000, // Rs.2,000 — one Annual subsidy fits, second does not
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

    // Budget left Rs.320.70 < Annual subsidy: user 222 gets NO 70% on Annual,
    // but Monthly subsidy (Rs.223.30) still fits. Eligibility is per-user.
    const b222 = await api(base, 'GET', '/api/bootstrap', null, h222);
    assert.equal(b222.json.prices['premium-annual'].firstPurchaseApplied, false);
    assert.equal(b222.json.prices['premium-annual'].offerReason, 'budget_exhausted');
    assert.equal(b222.json.prices['premium-annual'].payablePaise, 239900);
    assert.equal(b222.json.prices['premium-monthly'].payablePaise, 9570);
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
  // English-only UI + OFFICIAL STORE branding + splash + artwork.
  assert.ok(css.includes('OFFICIAL STORE') && css.includes('id="splash"') && css.includes('artwork.webp'));
  assert.ok(!/karo|chahiye|jald|Wapas|bachaoge/.test(css), 'no Hinglish in Mini App UI');
  const inline = css.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inline, 'inline script present');
  assert.doesNotThrow(() => new Function(inline[1]), 'inline script parses');
});
