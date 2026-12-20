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

async function postForm(url, fields, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  const res = await doFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  const json = await res.json().catch(() => ({}));
  return { httpStatus: res.status, json };
}

// Create (or idempotently re-fetch) the EXN Pay payment page for an order.
// amount is rupees with paise, e.g. payablePaise 9570 -> "95.70".
// charged_amount may differ by a few unique paise (auto-verify matching) —
// the customer must pay the exact amount shown on the payment page.
async function createExnPayOrder(paymentCfg, order, opts) {
  const o = opts || {};
  const base = (paymentCfg.baseUrl || 'https://exn-pay.onrender.com').replace(/\/+$/, '');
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
  const { json } = await postForm(base + '/api/create-order', fields, o.fetchImpl);
  const result = json && json.result;
  if (!json || json.status !== true || !result || !result.payment_url) {
    throw new Error((json && json.message) || 'EXN Pay could not create the payment page');
  }
  return {
    provider: 'exnpay',
    paymentUrl: result.payment_url,
    chargedAmount: Number(result.charged_amount != null ? result.charged_amount : amountPaise / 100),
    gatewayOrderId: result.orderId || result.order_id || '',
    expiresAt: result.expires_at || '',
  };
}

async function checkExnPayStatus(paymentCfg, orderId, fetchImpl) {
  const base = (paymentCfg.baseUrl || 'https://exn-pay.onrender.com').replace(/\/+$/, '');
  const { json } = await postForm(base + '/api/check-order-status', {
    user_token: paymentCfg.apiKey,
    order_id: orderId,
  }, fetchImpl);
  const result = json && json.result;
  if (!result || !result.txnStatus) {
    throw new Error((json && json.message) || 'EXN Pay status check failed');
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

module.exports = { exnPayReady, createExnPayOrder, checkExnPayStatus, verifyExnPayWebhook };
