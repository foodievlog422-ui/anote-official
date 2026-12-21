// EXN Pay (NexaBattle payment API) client — server-side only.
// API verified against ~/workspace/exn-pay/src/routes/api.ts + docs page:
//   POST {base}/api/create-order        form: user_token, amount (rupees),
//     order_id (our id), remark, webhook_url, redirect_url
//     -> { status:true, result:{ payment_url, charged_amount, ... } }
//   POST {base}/api/check-order-status  form: user_token, order_id
//     -> { result:{ txnStatus: SUCCESS|PENDING|FAILURE, amount, utr } }
//   Webhook: form POST order_id,status,amount,utr,customer_mobile with
//     x-exnpay-timestamp + x-exnpay-signature: sha256=<hex>
//     signature = HMAC-SHA256(whsec, '<timestamp>.<raw body>')
// The merchant API key comes ONLY from deployment env (owner pastes it
// himself). Never hardcode it, never send it to the Mini App client.
'use strict';

const crypto = require('crypto');

function exnPayReady(paymentCfg) {
  return Boolean(paymentCfg && (paymentCfg.apiKey || '').trim());
}

const DEFAULT_RETRY_DELAYS_MS = [1500, 4000];
const MAX_RETRY_AFTER_MS = 10000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function retryAfterMs(res) {
  try {
    const raw = res && res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('retry-after') : null;
    if (!raw) return null;
    const seconds = Number(raw);
    const ms = Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(raw) - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return null;
    return Math.min(ms, MAX_RETRY_AFTER_MS);
  } catch (e) { return null; }
}
function exnPayError(message, code, httpStatus) {
  const err = new Error(message);
  err.code = code;
  err.httpStatus = httpStatus || null;
  err.rateLimited = code === 'EXNPAY_RATE_LIMITED';
  return err;
}
function looksRateLimited(httpStatus, json) {
  if (httpStatus === 429) return true;
  const msg = String((json && json.message) || '');
  return /too many requests|rate.?limit/i.test(msg);
}

// EXN Pay is deployed on BOTH Vercel and Render (same app/DB). The Render
// host sits behind an edge rate limiter that answers plain-text 429
// "Too Many Requests" even on /health, while the Vercel host stays up —
// so a single base URL made deposits fail with "Payment service is busy"
// even though EXN Pay itself was healthy. Try bases in order: configured
// EXNPAY_BASE_URL first, then Vercel, then Render (deduped).
const FALLBACK_BASE_URLS = [
  'https://exn-pay.vercel.app',
  'https://exn-pay.onrender.com',
];
const DEFAULT_BASE_URL = FALLBACK_BASE_URLS[0];

function exnPayBaseUrls(paymentCfg) {
  const configured = String((paymentCfg && paymentCfg.baseUrl) || '')
    .trim().replace(/\/+$/, '');
  const chain = [];
  for (const base of [configured, ...FALLBACK_BASE_URLS]) {
    if (base && !chain.includes(base)) chain.push(base);
  }
  return chain;
}

// POST with base-URL fallback + bounded retry: on HTTP 429, HTTP 5xx or a
// network error, move to the NEXT base immediately (the other host is
// usually fine); if every base is transiently failing, wait (1.5s, then
// 4s; Retry-After honoured up to a 10s cap) and run the chain again.
// 4xx validation/auth answers are never retried or fallen back — the same
// API key would fail identically on every host. Retrying create-order is
// safe: the same order_id is resent and EXN Pay re-fetches the existing
// payment page idempotently.
async function postForm(paymentCfg, pathName, fields, opts) {
  const o = typeof opts === 'function' ? { fetchImpl: opts } : (opts || {});
  const doFetch = o.fetchImpl || fetch;
  const doSleep = o.sleepImpl || sleep;
  const delays = Array.isArray(o.retryDelaysMs) ? o.retryDelaysMs : DEFAULT_RETRY_DELAYS_MS;
  const bases = exnPayBaseUrls(paymentCfg);
  const body = new URLSearchParams(fields).toString();
  let lastError = null;
  for (let round = 0; round <= delays.length; round++) {
    let retryAfter = null;
    for (const base of bases) {
      let res;
      try {
        res = await doFetch(base + pathName, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body,
        });
      } catch (e) {
        lastError = exnPayError('EXN Pay is unreachable right now', 'EXNPAY_UNAVAILABLE', null);
        continue; // next base
      }
      const json = await res.json().catch(() => ({}));
      const httpStatus = res.status;
      const rateLimited = looksRateLimited(httpStatus, json);
      if (!rateLimited && httpStatus < 500) return { httpStatus, json };
      const ra = retryAfterMs(res);
      if (ra != null) retryAfter = Math.max(retryAfter || 0, ra);
      lastError = rateLimited
        ? exnPayError('EXN Pay rate limit reached', 'EXNPAY_RATE_LIMITED', httpStatus)
        : exnPayError('EXN Pay is unavailable right now', 'EXNPAY_UNAVAILABLE', httpStatus);
      // transient on this base -> try the next base right away
    }
    if (round < delays.length) {
      await doSleep(retryAfter != null ? retryAfter : delays[round]);
    }
  }
  throw lastError || exnPayError('EXN Pay request failed', 'EXNPAY_UNAVAILABLE', null);
}

// Create (or idempotently re-fetch) the EXN Pay payment page for an order.
// amount is rupees with paise, e.g. payablePaise 9570 -> "95.70".
// charged_amount may differ by a few unique paise (auto-verify matching) —
// the customer must pay the exact amount shown on the payment page.
async function createExnPayOrder(paymentCfg, order, opts) {
  const o = opts || {};
  const amountPaise = order.payablePaise != null ? order.payablePaise : order.amountPaise;
  const fields = {
    user_token: paymentCfg.apiKey,
    amount: (amountPaise / 100).toFixed(2),
    order_id: order.id,
    remark: order.remark || ('ANOTE OFFICIAL ' + order.productName + ' ' + order.planLabel),
  };
  if (o.publicUrl) {
    fields.webhook_url = o.publicUrl + '/api/exnpay/webhook';
    fields.redirect_url = o.publicUrl + '/#orders';
  }
  const { httpStatus, json } = await postForm(paymentCfg, '/api/create-order', fields, o);
  const result = json && json.result;
  if (!json || json.status !== true || !result || !result.payment_url) {
    throw exnPayError((json && json.message) || 'EXN Pay could not create the payment page',
      'EXNPAY_REJECTED', httpStatus);
  }
  return {
    provider: 'exnpay',
    paymentUrl: result.payment_url,
    chargedAmount: Number(result.charged_amount != null ? result.charged_amount : amountPaise / 100),
    gatewayOrderId: result.orderId || result.order_id || '',
    expiresAt: result.expires_at || '',
  };
}

async function checkExnPayStatus(paymentCfg, orderId, fetchImplOrOpts) {
  const { httpStatus, json } = await postForm(paymentCfg, '/api/check-order-status', {
    user_token: paymentCfg.apiKey,
    order_id: orderId,
  }, fetchImplOrOpts);
  const result = json && json.result;
  if (!result || !result.txnStatus) {
    throw exnPayError((json && json.message) || 'EXN Pay status check failed',
      'EXNPAY_REJECTED', httpStatus);
  }
  return {
    txnStatus: String(result.txnStatus).toUpperCase(),
    amount: result.amount != null ? Number(result.amount) : null,
    utr: result.utr || '',
  };
}

// Verify webhook signature over the RAW body (before parsing).
// Returns true when no secret is configured (owner has not set one yet) —
// callers should still cross-check via check-order-status in that case.
function verifyExnPayWebhook(paymentCfg, headers, rawBody, nowSeconds) {
  const secret = ((paymentCfg && paymentCfg.webhookSecret) || '').trim();
  if (!secret) return { ok: true, signed: false };
  const ts = String(headers['x-exnpay-timestamp'] || '');
  const sig = String(headers['x-exnpay-signature'] || '').replace(/^sha256=/, '');
  const now = nowSeconds || Math.floor(Date.now() / 1000);
  if (!ts || !sig || Math.abs(now - Number(ts)) >= 300) return { ok: false, signed: true };
  const expected = crypto.createHmac('sha256', secret)
    .update(ts + '.' + rawBody).digest('hex');
  const ok = sig.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  return { ok, signed: true };
}

module.exports = { exnPayReady, createExnPayOrder, checkExnPayStatus, verifyExnPayWebhook, exnPayBaseUrls, DEFAULT_BASE_URL };
