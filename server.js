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
const { exnPayReady, createExnPayOrder, checkExnPayStatus, verifyExnPayWebhook } = require('./exnpay.js');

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
  function readRawBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (ch) => {
        size += ch.length;
        if (size > 64 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
        chunks.push(ch);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }
  async function readBody(req) {
    const raw = await readRawBody(req);
    if (!raw) return {};
    try { return JSON.parse(raw); } catch (e) { throw new Error('invalid JSON body'); }
  }

  // Attach EXN Pay payment page to a pending order. On failure the order
  // stays pending_payment (budget reserve holds) and the caller surfaces a
  // clear English error; the customer can retry from the Orders tab.
  async function attachPayment(state, order) {
    const payment = await createExnPayOrder(cfg.payment, order, {
      fetchImpl, publicUrl: cfg.publicUrl || 'https://anote-official.vercel.app',
    });
    const orders = state.orders.map((x) => (x.id === order.id ? { ...x, payment } : x));
    const next = { ...state, orders };
    store.save(next);
    return { state: next, order: orders.find((x) => x.id === order.id), payment };
  }

  // Apply a final EXN Pay verdict to a pending order (idempotent).
  function applyPaymentVerdict(state, order, txnStatus, utr) {
    if (order.status !== 'pending_payment') return { state, order, changed: false };
    const target = txnStatus === 'SUCCESS' ? 'paid' : txnStatus === 'FAILURE' ? 'failed' : null;
    if (!target) return { state, order, changed: false };
    const result = L.setOrderStatus(state, order.id, target);
    const orders = result.state.orders.map((x) => (x.id === order.id
      ? { ...x, paymentMethod: target === 'paid' ? 'exnpay' : x.paymentMethod,
          payment: { ...(x.payment || {}), provider: 'exnpay', txnStatus, utr: utr || (x.payment && x.payment.utr) || '' } }
      : x));
    const next = { ...result.state, orders };
    store.save(next);
    return { state: next, order: orders.find((x) => x.id === order.id), changed: true };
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

  function loadState() {
    const raw = store.load();
    const exp = L.expirePendingOrders(raw);
    if (exp.changed) store.save(exp.state);
    return exp.state;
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
  function publicOrder(ord, admin) {
    // statusLabel is the exact customer wording; refundPending flags a
    // rejected EXN-Pay-paid order awaiting the owner's manual refund (no
    // refund API). Wallet-paid rejects refund to balance automatically.
    // Delivery note may hold a gift voucher code: customer sees it only
    // after Delivered; admin always sees it.
    return {
      ...ord,
      deliveryNote: (admin || ord.status === 'delivered') ? (ord.deliveryNote || '') : '',
      statusLabel: L.statusLabel(ord.status),
      refundPending: ord.status === 'rejected' && ord.paymentMethod !== 'wallet',
      placed: ord.status !== 'pending_payment',
    };
  }
  function walletInfo(state, userId) {
    return {
      balancePaise: L.walletBalancePaise(state, userId),
      minDepositPaise: L.MIN_WALLET_DEPOSIT_PAISE,
      deposits: (state.deposits || [])
        .filter((d) => String(d.telegramUserId) === String(userId)),
    };
  }
  // Attach EXN Pay payment page to a pending wallet deposit.
  async function attachDepositPayment(state, deposit) {
    const payment = await createExnPayOrder(cfg.payment, {
      id: deposit.id,
      amountPaise: deposit.amountPaise,
      remark: 'ANOTE OFFICIAL wallet deposit',
    }, { fetchImpl, publicUrl: cfg.publicUrl || 'https://anote-official.vercel.app' });
    const deposits = state.deposits.map((d) => (d.id === deposit.id ? { ...d, payment } : d));
    const next = { ...state, deposits };
    store.save(next);
    return { state: next, deposit: deposits.find((d) => d.id === deposit.id), payment };
  }
  function applyDepositVerdict(state, deposit, txnStatus, utr) {
    const result = L.applyDepositVerdict(state, deposit.id, txnStatus, utr);
    if (result.changed) store.save(result.state);
    return result;
  }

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
        const state = loadState();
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
          wallet: walletInfo(state, userId),
          orders: ownOrders(state, userId).map(publicOrder),
          admin: auth.isAdmin
            ? {
                orders: state.orders.filter(o=>o.status!=='pending_payment').map(o=>publicOrder(o,true)),
                budget: L.budgetSummary(state, lcfg),
                teamDestinationSet: Boolean(cfg.teamDestination),
              }
            : null,
        });
      }

      if (req.method === 'GET' && pathname === '/api/orders') {
        const auth = authenticate(req, res);
        if (!auth) return;
        const state = loadState();
        return sendJson(res, 200, { ok: true, orders: ownOrders(state, String(auth.user.id)).map(publicOrder) });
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
        const state = loadState();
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
        // Optional wallet payment at checkout. Direct EXN Pay stays the
        // default; insufficient balance creates NO order (no budget hold).
        if (String(body.paymentMethod || '') === 'wallet') {
          try {
            const paid = L.payOrderWithWallet(made.state, made.order.id, String(auth.user.id));
            store.save(paid.state);
            return sendJson(res, 201, {
              ok: true,
              order: publicOrder(paid.order),
              payment: { ...L.paymentSetup(cfg.payment), method: 'wallet' },
              wallet: walletInfo(paid.state, String(auth.user.id)),
            });
          } catch (e) {
            return sendJson(res, 400, {
              ok: false,
              error: e.code || 'WALLET_PAYMENT_FAILED',
              message: e.message,
              balancePaise: e.balancePaise,
              shortfallPaise: e.shortfallPaise,
            });
          }
        }
        store.save(made.state);
        const setup = L.paymentSetup(cfg.payment);
        if (!setup.ready) {
          return sendJson(res, 201, { ok: true, order: made.order, payment: setup });
        }
        try {
          const attached = await attachPayment(made.state, made.order);
          return sendJson(res, 201, {
            ok: true,
            order: attached.order,
            payment: { ...setup, paymentUrl: attached.payment.paymentUrl, chargedAmount: attached.payment.chargedAmount },
          });
        } catch (e) {
          // Order + budget reserve stay; customer retries from Orders tab.
          return sendJson(res, 201, {
            ok: true,
            order: made.order,
            payment: setup,
            paymentError: 'Payment page could not be created right now. Your order is not placed yet — please tap Pay now in the Orders tab to try again.',
          });
        }
      }

      // (Re)create the EXN Pay payment page for a pending order.
      const payMatch = pathname.match(/^\/api\/orders\/([^/]+)\/pay$/);
      if (req.method === 'POST' && payMatch) {
        const auth = authenticate(req, res);
        if (!auth) return;
        if (!exnPayReady(cfg.payment)) {
          return sendJson(res, 501, { ok: false, error: 'PAYMENT_NOT_READY', message: 'Payment setup is pending. Please do not send payment yet.' });
        }
        const state = loadState();
        const order = state.orders.find((x) => x.id === payMatch[1]);
        if (!order || String(order.telegramUserId) !== String(auth.user.id)) {
          return sendJson(res, 404, { ok: false, error: 'ORDER_NOT_FOUND' });
        }
        if (order.status !== 'pending_payment') {
          return sendJson(res, 409, { ok: false, error: 'ORDER_NOT_PENDING', message: 'This order is not waiting for payment.' });
        }
        try {
          const attached = await attachPayment(state, order);
          return sendJson(res, 200, {
            ok: true, order: attached.order,
            paymentUrl: attached.payment.paymentUrl,
            chargedAmount: attached.payment.chargedAmount,
          });
        } catch (e) {
          return sendJson(res, 502, { ok: false, error: 'PAYMENT_PAGE_FAILED', message: 'Payment page could not be created right now. Please try again in a minute.' });
        }
      }

      // Fallback status poll (webhook is primary): ask EXN Pay directly.
      const payStatusMatch = pathname.match(/^\/api\/orders\/([^/]+)\/payment-status$/);
      if (req.method === 'POST' && payStatusMatch) {
        const auth = authenticate(req, res);
        if (!auth) return;
        if (!exnPayReady(cfg.payment)) {
          return sendJson(res, 501, { ok: false, error: 'PAYMENT_NOT_READY', message: 'Payment setup is pending.' });
        }
        const state = loadState();
        const order = state.orders.find((x) => x.id === payStatusMatch[1]);
        if (!order || String(order.telegramUserId) !== String(auth.user.id)) {
          return sendJson(res, 404, { ok: false, error: 'ORDER_NOT_FOUND' });
        }
        try {
          const verdict = await checkExnPayStatus(cfg.payment, order.id, fetchImpl);
          const applied = applyPaymentVerdict(state, order, verdict.txnStatus, verdict.utr);
          return sendJson(res, 200, { ok: true, order: applied.order, txnStatus: verdict.txnStatus });
        } catch (e) {
          return sendJson(res, 502, { ok: false, error: 'STATUS_CHECK_FAILED', message: 'Could not check payment status right now. Please try again in a minute.' });
        }
      }

      // Pay a pending order from wallet balance (Orders tab alternative
      // to direct EXN Pay; deposit is never required to buy).
      const payWalletMatch = pathname.match(/^\/api\/orders\/([^/]+)\/pay-wallet$/);
      if (req.method === 'POST' && payWalletMatch) {
        const auth = authenticate(req, res);
        if (!auth) return;
        const state = loadState();
        const order = state.orders.find((x) => x.id === payWalletMatch[1]);
        if (!order || String(order.telegramUserId) !== String(auth.user.id)) {
          return sendJson(res, 404, { ok: false, error: 'ORDER_NOT_FOUND' });
        }
        try {
          const paid = L.payOrderWithWallet(state, order.id, String(auth.user.id));
          store.save(paid.state);
          return sendJson(res, 200, {
            ok: true, order: publicOrder(paid.order),
            wallet: walletInfo(paid.state, String(auth.user.id)),
          });
        } catch (e) {
          return sendJson(res, e.code === 'INSUFFICIENT_WALLET' ? 400 : 409, {
            ok: false, error: e.code || 'WALLET_PAYMENT_FAILED', message: e.message,
            balancePaise: e.balancePaise, shortfallPaise: e.shortfallPaise,
          });
        }
      }

      // ---- wallet (optional deposit, minimum Rs.149) ----
      if (req.method === 'GET' && pathname === '/api/wallet') {
        const auth = authenticate(req, res);
        if (!auth) return;
        return sendJson(res, 200, { ok: true, wallet: walletInfo(loadState(), String(auth.user.id)) });
      }

      if (req.method === 'POST' && pathname === '/api/wallet/deposit') {
        const auth = authenticate(req, res);
        if (!auth) return;
        const body = await readBody(req);
        const amountPaise = body.amountPaise != null
          ? Math.round(Number(body.amountPaise))
          : Math.round(Number(body.amountRupees) * 100);
        const check = L.validateWalletDeposit(amountPaise);
        if (!check.ok) {
          return sendJson(res, 400, { ok: false, error: 'DEPOSIT_TOO_SMALL', message: check.message });
        }
        if (!exnPayReady(cfg.payment)) {
          return sendJson(res, 501, { ok: false, error: 'PAYMENT_NOT_READY', message: 'Payment setup is pending. Please do not send payment yet.' });
        }
        const state = loadState();
        const made = L.createDeposit(state, String(auth.user.id), amountPaise, {
          id: 'WALLET-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
        });
        store.save(made.state);
        try {
          const attached = await attachDepositPayment(made.state, made.deposit);
          return sendJson(res, 201, {
            ok: true, deposit: attached.deposit,
            paymentUrl: attached.payment.paymentUrl,
            chargedAmount: attached.payment.chargedAmount,
            wallet: walletInfo(attached.state, String(auth.user.id)),
          });
        } catch (e) {
          return sendJson(res, 201, {
            ok: true, deposit: made.deposit,
            paymentError: 'Payment page could not be created right now. Your deposit is saved — please tap Pay now in the Wallet tab to try again.',
            wallet: walletInfo(made.state, String(auth.user.id)),
          });
        }
      }

      const depositPayMatch = pathname.match(/^\/api\/wallet\/deposits\/([^/]+)\/pay$/);
      if (req.method === 'POST' && depositPayMatch) {
        const auth = authenticate(req, res);
        if (!auth) return;
        if (!exnPayReady(cfg.payment)) {
          return sendJson(res, 501, { ok: false, error: 'PAYMENT_NOT_READY', message: 'Payment setup is pending.' });
        }
        const state = loadState();
        const deposit = (state.deposits || []).find((d) => d.id === depositPayMatch[1]);
        if (!deposit || String(deposit.telegramUserId) !== String(auth.user.id)) {
          return sendJson(res, 404, { ok: false, error: 'DEPOSIT_NOT_FOUND' });
        }
        if (deposit.status !== 'pending') {
          return sendJson(res, 409, { ok: false, error: 'DEPOSIT_NOT_PENDING', message: 'This deposit is not waiting for payment.' });
        }
        try {
          const attached = await attachDepositPayment(state, deposit);
          return sendJson(res, 200, {
            ok: true, deposit: attached.deposit,
            paymentUrl: attached.payment.paymentUrl,
            chargedAmount: attached.payment.chargedAmount,
          });
        } catch (e) {
          return sendJson(res, 502, { ok: false, error: 'PAYMENT_PAGE_FAILED', message: 'Payment page could not be created right now. Please try again in a minute.' });
        }
      }

      const depositStatusMatch = pathname.match(/^\/api\/wallet\/deposits\/([^/]+)\/status$/);
      if (req.method === 'POST' && depositStatusMatch) {
        const auth = authenticate(req, res);
        if (!auth) return;
        if (!exnPayReady(cfg.payment)) {
          return sendJson(res, 501, { ok: false, error: 'PAYMENT_NOT_READY', message: 'Payment setup is pending.' });
        }
        const state = loadState();
        const deposit = (state.deposits || []).find((d) => d.id === depositStatusMatch[1]);
        if (!deposit || String(deposit.telegramUserId) !== String(auth.user.id)) {
          return sendJson(res, 404, { ok: false, error: 'DEPOSIT_NOT_FOUND' });
        }
        try {
          const verdict = await checkExnPayStatus(cfg.payment, deposit.id, fetchImpl);
          const applied = applyDepositVerdict(state, deposit, verdict.txnStatus, verdict.utr);
          return sendJson(res, 200, {
            ok: true, deposit: applied.deposit, txnStatus: verdict.txnStatus,
            wallet: walletInfo(applied.state, String(auth.user.id)),
          });
        } catch (e) {
          return sendJson(res, 502, { ok: false, error: 'STATUS_CHECK_FAILED', message: 'Could not check deposit status right now. Please try again in a minute.' });
        }
      }

      // EXN Pay webhook: form POST, signature over RAW body. Reply 200 OK.
      if (req.method === 'POST' && pathname === '/api/exnpay/webhook') {
        const raw = await readRawBody(req);
        const verdict = verifyExnPayWebhook(cfg.payment, req.headers, raw);
        if (!verdict.ok) {
          res.writeHead(401, { 'content-type': 'text/plain' });
          return res.end('BAD SIGNATURE');
        }
        const form = new URLSearchParams(raw);
        const orderId = form.get('order_id') || '';
        const status = String(form.get('status') || '').toUpperCase();
        const state = loadState();
        const order = state.orders.find((x) => x.id === orderId);
        if (order && (status === 'SUCCESS' || status === 'FAILURE')) {
          // Amount guard: webhook amount is the base order amount in rupees.
          const amount = Number(form.get('amount'));
          const amountOk = !Number.isFinite(amount) || Math.abs(amount - order.payablePaise / 100) < 0.005;
          if (amountOk) applyPaymentVerdict(state, order, status, form.get('utr') || '');
        } else if (status === 'SUCCESS' || status === 'FAILURE') {
          // Wallet deposit webhook (order_id = WALLET-...): credit once.
          const deposit = (state.deposits || []).find((d) => d.id === orderId);
          if (deposit) {
            const amount = Number(form.get('amount'));
            const amountOk = !Number.isFinite(amount) || Math.abs(amount - deposit.amountPaise / 100) < 0.005;
            if (amountOk) applyDepositVerdict(state, deposit, status, form.get('utr') || '');
          }
        }
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('OK');
      }

      const cancelMatch = pathname.match(/^\/api\/orders\/([^/]+)\/cancel$/);
      if (req.method === 'POST' && cancelMatch) {
        const auth = authenticate(req, res);
        if (!auth) return;
        const state = loadState();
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
        const state = loadState();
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
        return sendJson(res, 200, { ok: true, orders: loadState().orders.filter(o=>o.status!=='pending_payment').map(o=>publicOrder(o,true)) });
      }

      const forwardMatch = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/forward$/);
      if (req.method === 'GET' && forwardMatch) {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        const order = loadState().orders.find((x) => x.id === forwardMatch[1]);
        if (!order) return sendJson(res, 404, { ok: false, error: 'ORDER_NOT_FOUND' });
        return sendJson(res, 200, { ok: true, text: L.formatOrderForTeam(order) });
      }

      // Owner decision on a PAID order: Approve (delivery within 7 days)
      // or Reject (manual refund pending, budget/eligibility released).
      // Idempotent; only paid orders can be decided.
      const decisionMatch = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/(approve|reject)$/);
      if (req.method === 'POST' && decisionMatch) {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        const state = loadState();
        const existing = state.orders.find((x) => x.id === decisionMatch[1]);
        if (!existing) return sendJson(res, 404, { ok: false, error: 'ORDER_NOT_FOUND' });
        const target = decisionMatch[2] === 'approve' ? 'approved' : 'rejected';
        try {
          const result = L.setOrderStatus(state, existing.id, target);
          store.save(result.state);
          return sendJson(res, 200, {
            ok: true,
            order: publicOrder(result.order),
            budget: L.budgetSummary(result.state, lcfg),
          });
        } catch (e) {
          return sendJson(res, 409, {
            ok: false, error: 'BAD_TRANSITION',
            message: 'Only a paid order can be approved or rejected. This order is ' + L.statusLabel(existing.status) + '.',
          });
        }
      }

      const statusMatch = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/status$/);
      if (req.method === 'POST' && statusMatch) {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        const body = await readBody(req);
        const state = loadState();
        const wanted = String(body.status || '');
        if (!['delivered','refunded','cancelled','failed'].includes(wanted)) {
          return sendJson(res,409,{ok:false,error:'BAD_TRANSITION',message:'Orders become Paid only after confirmed payment. Admin cannot mark an unpaid order as paid, approved or delivered.'});
        }
        try {
          const result = L.setOrderStatus(state, statusMatch[1], wanted, {
            deliveryNote: String(body.deliveryNote || ''),
          });
          store.save(result.state);
          return sendJson(res, 200, {
            ok: true,
            order: publicOrder(result.order),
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
        const state = loadState();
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
