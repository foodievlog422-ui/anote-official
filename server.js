// ANOTE OFFICIAL backend — zero-dependency Node http server.
// Serves the Mini App + JSON API with server-side offer/budget enforcement.
// Modes:
//   BOT_TOKEN env empty  -> local DEMO mode (clearly-marked demo user,
//                           webhook deferred, admin open for local testing)
//   BOT_TOKEN env set    -> Telegram mode (initData HMAC verified on API,
//                           admin restricted to ADMIN_TELEGRAM_IDS,
//                           webhook live). Token only ever from env.
// Payment collection stays disabled while payment config is empty.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('./logic.js');
const { loadConfig } = require('./config.js');
const { createJsonFileStore } = require('./store.js');
const { verifyInitData, buildBotReply, telegramApi, setupBot } = require('./telegram.js');

const DEMO_USER = { id: 'demo-user', first_name: 'Demo', username: 'demo_user', demo: true };
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/logic.js': ['logic.js', 'text/javascript; charset=utf-8'],
  '/artwork.webp': ['artwork.webp', 'image/webp'],
  '/artwork.png': ['artwork.png', 'image/png'],
};

function logicConfig(cfg) {
  return {
    normalDiscountPercent: cfg.normalDiscountPercent,
    sponsorBudgetPaise: cfg.sponsorBudgetPaise,
  };
}

function createHandler(options) {
  const o = options || {};
  const cfg = o.config || loadConfig();
  const store = o.store || createJsonFileStore(cfg.dataFile);
  const fetchImpl = o.fetchImpl; // injectable for tests; undefined = global fetch
  const telegramMode = Boolean(cfg.botToken);
  const lcfg = logicConfig(cfg);

  function sendJson(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(body);
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (ch) => {
        size += ch.length;
        if (size > 64 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
        chunks.push(ch);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return resolve({});
        try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('invalid JSON body')); }
      });
      req.on('error', reject);
    });
  }

  // Returns { user, isAdmin } or sends an error response and returns null.
  function authenticate(req, res) {
    if (!telegramMode) {
      // Local demo only — never claim this is real Telegram auth.
      return { user: DEMO_USER, isAdmin: cfg.demoAdmin !== false, demo: true };
    }
    const initData = req.headers['x-telegram-init-data'] || '';
    const verified = verifyInitData(initData, cfg.botToken);
    if (!verified.ok) {
      sendJson(res, 401, { ok: false, error: 'UNAUTHORIZED', reason: verified.reason });
      return null;
    }
    const user = verified.user;
    return { user, isAdmin: cfg.adminTelegramIds.includes(String(user.id)), demo: false };
  }
  function requireAdmin(req, res) {
    const auth = authenticate(req, res);
    if (!auth) return null;
    if (!auth.isAdmin) {
      sendJson(res, 403, { ok: false, error: 'ADMIN_ONLY' });
      return null;
    }
    return auth;
  }

  function ownOrders(state, userId) {
    return state.orders.filter((ord) => String(ord.telegramUserId) === String(userId));
  }
  function planPrices(state, userId) {
    const prices = {};
    for (const product of L.CATALOG) {
      for (const plan of product.plans) {
        prices[plan.id] = L.draftOrder(state, plan.id, lcfg, userId);
      }
    }
    return prices;
  }
  function publicOrder(ord) { return ord; } // orders hold no secrets

  async function handler(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    try {
      // ---- static Mini App (whitelist only, no path traversal) ----
      if (req.method === 'GET' && STATIC[pathname]) {
        const [file, type] = STATIC[pathname];
        const body = fs.readFileSync(path.join(__dirname, file));
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
        return res.end(body);
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          mode: telegramMode ? 'telegram' : 'demo',
          paymentReady: L.paymentSetup(cfg.payment).ready,
          botName: cfg.botName,
        });
      }

      // One-time bot setup using env token server-side (webhook+commands+
      // menu). Idempotent; only points webhook at this deployment's URL.
      if (req.method === 'POST' && pathname === '/api/setup-bot') {
        if (!telegramMode) return sendJson(res, 501, { ok: false, error: 'BOT_DEFERRED' });
        const setupCfg = { ...cfg, publicUrl: cfg.publicUrl || 'https://anote-official.vercel.app' };
        const r = await setupBot(setupCfg, fetchImpl);
        return sendJson(res, 200, {
          ok: true, username: r.me && r.me.username,
          webhook: Boolean(r.webhook), commands: Boolean(r.commands),
          menuButton: Boolean(r.menuButton),
        });
      }

      if (req.method === 'GET' && pathname === '/api/catalog') {
        return sendJson(res, 200, {
          ok: true,
          botName: cfg.botName,
          catalog: L.CATALOG,
          payment: L.paymentSetup(cfg.payment),
        });
      }

      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        const auth = authenticate(req, res);
        if (!auth) return;
        const state = store.load();
        const userId = String(auth.user.id);
        const monthly = L.findPlan('premium-monthly').plan;
        const offer = L.canApplyFirstPurchase(state, monthly, lcfg, userId);
        return sendJson(res, 200, {
          ok: true,
          mode: telegramMode ? 'telegram' : 'demo',
          user: {
            id: userId,
            firstName: auth.user.first_name || '',
            username: auth.user.username || '',
            demo: Boolean(auth.demo),
          },
          isAdmin: auth.isAdmin,
          botName: cfg.botName,
          catalog: L.CATALOG,
          payment: L.paymentSetup(cfg.payment),
          normalDiscountPercent: cfg.normalDiscountPercent,
          firstPurchase: { eligible: offer.ok, reason: offer.reason },
          prices: planPrices(state, userId),
          orders: ownOrders(state, userId).map(publicOrder),
          admin: auth.isAdmin
            ? {
                orders: state.orders.map(publicOrder),
                budget: L.budgetSummary(state, lcfg),
                teamDestinationSet: Boolean(cfg.teamDestination),
              }
            : null,
        });
      }

      if (req.method === 'GET' && pathname === '/api/orders') {
        const auth = authenticate(req, res);
        if (!auth) return;
        const state = store.load();
        return sendJson(res, 200, { ok: true, orders: ownOrders(state, String(auth.user.id)) });
      }

      if (req.method === 'POST' && pathname === '/api/orders') {
        const auth = authenticate(req, res);
        if (!auth) return;
        const body = await readBody(req);
        const deliveryTarget = String(body.deliveryTarget || '').trim();
        if (!deliveryTarget) {
          return sendJson(res, 400, { ok: false, error: 'DELIVERY_TARGET_REQUIRED' });
        }
        const customerTelegram = String(body.customerTelegram || '').trim() ||
          (auth.user.username ? '@' + auth.user.username : '');
        const state = store.load();
        let made;
        try {
          made = L.createOrder(state, String(body.planId || ''), {
            telegramUserId: String(auth.user.id),
            customerTelegram,
            deliveryTarget,
          }, { id: 'GS-' + crypto.randomBytes(4).toString('hex').toUpperCase() }, lcfg);
        } catch (e) {
          return sendJson(res, 400, { ok: false, error: 'ORDER_REJECTED', message: e.message });
        }
        store.save(made.state);
        return sendJson(res, 201, {
          ok: true,
          order: made.order,
          payment: L.paymentSetup(cfg.payment),
        });
      }

      const cancelMatch = pathname.match(/^\/api\/orders\/([^/]+)\/cancel$/);
      if (req.method === 'POST' && cancelMatch) {
        const auth = authenticate(req, res);
        if (!auth) return;
        const state = store.load();
        const order = state.orders.find((x) => x.id === cancelMatch[1]);
        if (!order || String(order.telegramUserId) !== String(auth.user.id)) {
          return sendJson(res, 404, { ok: false, error: 'ORDER_NOT_FOUND' });
        }
        try {
          const result = L.setOrderStatus(state, order.id, 'cancelled');
          store.save(result.state);
          return sendJson(res, 200, { ok: true, order: result.order });
        } catch (e) {
          return sendJson(res, 409, { ok: false, error: 'BAD_TRANSITION', message: e.message });
        }
      }

      // ---- admin ----
      if (req.method === 'GET' && pathname === '/api/admin/summary') {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        const state = store.load();
        return sendJson(res, 200, {
          ok: true,
          budget: L.budgetSummary(state, lcfg),
          orderCount: state.orders.length,
          paymentReady: L.paymentSetup(cfg.payment).ready,
          teamDestinationSet: Boolean(cfg.teamDestination),
          mode: telegramMode ? 'telegram' : 'demo',
        });
      }

      if (req.method === 'GET' && pathname === '/api/admin/orders') {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        return sendJson(res, 200, { ok: true, orders: store.load().orders });
      }

      const forwardMatch = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/forward$/);
      if (req.method === 'GET' && forwardMatch) {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        const order = store.load().orders.find((x) => x.id === forwardMatch[1]);
        if (!order) return sendJson(res, 404, { ok: false, error: 'ORDER_NOT_FOUND' });
        return sendJson(res, 200, { ok: true, text: L.formatOrderForTeam(order) });
      }

      const statusMatch = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/status$/);
      if (req.method === 'POST' && statusMatch) {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        const body = await readBody(req);
        const state = store.load();
        try {
          const result = L.setOrderStatus(state, statusMatch[1], String(body.status || ''), {
            deliveryNote: String(body.deliveryNote || ''),
          });
          store.save(result.state);
          return sendJson(res, 200, {
            ok: true,
            order: result.order,
            budget: L.budgetSummary(result.state, lcfg),
          });
        } catch (e) {
          const missing = /not found/.test(e.message);
          return sendJson(res, missing ? 404 : 409, {
            ok: false, error: missing ? 'ORDER_NOT_FOUND' : 'BAD_TRANSITION', message: e.message,
          });
        }
      }

      // ---- Telegram bot webhook ----
      if (req.method === 'POST' && pathname === '/tg/webhook') {
        if (!telegramMode) {
          return sendJson(res, 501, {
            ok: false,
            error: 'BOT_DEFERRED',
            message: 'Bot token is not set in the deployment environment yet.',
          });
        }
        if (cfg.webhookSecret &&
            req.headers['x-telegram-bot-api-secret-token'] !== cfg.webhookSecret) {
          return sendJson(res, 403, { ok: false, error: 'BAD_WEBHOOK_SECRET' });
        }
        const update = await readBody(req);
        const state = store.load();
        const reply = buildBotReply(update, {
          botName: cfg.botName,
          publicUrl: cfg.publicUrl,
          ordersForUser: (uid) => ownOrders(state, uid),
        });
        if (reply) {
          const { method, ...payload } = reply;
          await telegramApi(cfg.botToken, method, payload, fetchImpl);
        }
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: 'SERVER_ERROR', message: e.message });
    }
  }

  return handler;
}

function createServer(options) {
  return http.createServer(createHandler(options));
}

if (require.main === module) {
  const cfg = loadConfig();
  const server = createServer({ config: cfg });
  server.listen(cfg.port, () => {
    console.log('ANOTE OFFICIAL server: http://127.0.0.1:' + cfg.port +
      '  mode=' + (cfg.botToken ? 'telegram' : 'demo (BOT_TOKEN env empty)') +
      '  payment=' + (L.paymentSetup(cfg.payment).ready ? 'ready' : 'disabled'));
  });
}

// Vercel Node preset builds server.js directly as the root function and
// requires a DEFAULT export (function or server) — without it GET / dies
// with FUNCTION_INVOCATION_FAILED. Default handler mirrors api/index.js:
// ephemeral /tmp store, demo admin OFF unless env enables it.
const defaultCfg = loadConfig();
if (process.env.VERCEL && !process.env.DATA_FILE) defaultCfg.dataFile = '/tmp/anote-orders.json';
if (process.env.VERCEL && !process.env.DEMO_ADMIN) defaultCfg.demoAdmin = false;
if (!defaultCfg.botUsername) defaultCfg.botUsername = 'anoteofficialbot';
const defaultHandler = createHandler({
  config: defaultCfg,
  store: createJsonFileStore(defaultCfg.dataFile),
});

module.exports = defaultHandler;
module.exports.default = defaultHandler;
module.exports.createHandler = createHandler;
module.exports.createServer = createServer;
module.exports.DEMO_USER = DEMO_USER;
