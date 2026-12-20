// Telegram helpers: Mini App initData verification, bot replies, setup.
// No network call happens on import. setupBot() is only run by
// scripts/setup-bot.js after the owner puts BOT_TOKEN + PUBLIC_URL in env.
'use strict';

const crypto = require('crypto');

// Verify Telegram Mini App initData per official spec:
// secret = HMAC_SHA256(key="WebAppData", message=botToken)
// hash   = HMAC_SHA256(key=secret, message=data_check_string)
function verifyInitData(initData, botToken, opts) {
  const o = opts || {};
  if (!botToken) return { ok: false, reason: 'no_bot_token' };
  if (!initData || typeof initData !== 'string') return { ok: false, reason: 'missing_init_data' };
  let params;
  try { params = new URLSearchParams(initData); } catch (e) { return { ok: false, reason: 'bad_init_data' }; }
  const hash = params.get('hash');
  if (!hash) return { ok: false, reason: 'missing_hash' };
  params.delete('hash');
  const checkString = Array.from(params.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => k + '=' + v)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = crypto.createHmac('sha256', secret).update(checkString).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(hash, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad_hash' };
  }
  const authDate = Number(params.get('auth_date') || 0);
  const maxAgeSec = o.maxAgeSec == null ? 86400 : o.maxAgeSec;
  const nowSec = o.nowSec == null ? Math.floor(Date.now() / 1000) : o.nowSec;
  if (!authDate || nowSec - authDate > maxAgeSec || authDate - nowSec > 300) {
    return { ok: false, reason: 'stale_auth_date' };
  }
  let user = null;
  try { user = JSON.parse(params.get('user') || 'null'); } catch (e) { user = null; }
  if (!user || user.id == null) return { ok: false, reason: 'missing_user' };
  return { ok: true, user, authDate };
}

// Build a signed initData string — for tests only (fake token).
function signInitDataForTest(fields, botToken) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) params.set(k, String(v));
  const checkString = Array.from(params.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => k + '=' + v)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secret).update(checkString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

// Exact customer status wording (mirrors logic.js STATUS_LABEL).
const STATUS_LABEL = {
  pending_payment: 'Payment pending — order not placed yet',
  paid: 'Paid — awaiting approval',
  approved: 'Approved — delivery within 7 days',
  rejected: 'Rejected',
  sent_to_team: 'Processing',
  delivered: 'Delivered',
  refunded: 'Refunded',
  failed: 'Payment failed',
  cancelled: 'Cancelled',
};
function statusLabel(status) { return STATUS_LABEL[status] || String(status || '').replace(/_/g, ' '); }

// Pure bot reply builder (no network): returns a sendMessage payload or null.
function buildBotReply(update, ctx) {
  const c = ctx || {};
  const msg = update && (update.message || update.edited_message);
  if (!msg || !msg.chat || typeof msg.text !== 'string') return null;
  const chatId = msg.chat.id;
  const cmd = msg.text.trim().split(/\s+/)[0].split('@')[0].toLowerCase();
  const botName = c.botName || 'ANOTE OFFICIAL';
  const openAppButton = c.publicUrl
    ? { reply_markup: { inline_keyboard: [[{ text: 'Open Store', web_app: { url: c.publicUrl } }]] } }
    : {};
  if (cmd === '/start') {
    return Object.assign({
      method: 'sendMessage',
      chat_id: chatId,
      text:
        'Welcome to ' + botName + ' — Official Store.\n' +
        'Telegram Premium, Free Fire Diamonds, BGMI UC and gift cards, all in one place.\n' +
        '70% OFF is pre-applied on your first order — no code needed.\n' +
        (c.publicUrl ? 'Tap the button below to open the store.' : 'The store is launching soon.'),
    }, openAppButton);
  }
  if (cmd === '/id') {
    const uid = msg.from && msg.from.id != null ? String(msg.from.id) : 'unknown';
    return Object.assign({ method:'sendMessage', chat_id:chatId,
      text:'Your Telegram ID is: ' + uid }, openAppButton);
  }
  if (cmd === '/orders') {
    const orders = (c.ordersForUser && msg.from) ? c.ordersForUser(String(msg.from.id)) : [];
    const text = orders.length
      ? 'Your orders:\n' + orders.slice(-10).map((o) =>
          o.id + ' — ' + o.productName + ' (' + o.planLabel + ') — ' + statusLabel(o.status)
        ).join('\n')
      : 'You have no orders yet. Open the store and place your first order.';
    return Object.assign({ method: 'sendMessage', chat_id: chatId, text }, openAppButton);
  }
  if (cmd === '/help') {
    return Object.assign({
      method: 'sendMessage',
      chat_id: chatId,
      text:
        botName + ' — Official Store\n/start — open the store\n/orders — view your orders\n/help — this message\n' +
        '70% OFF is auto-applied on your first purchase. Pay directly for your order at checkout — no wallet top-up needed.',
    }, openAppButton);
  }
  return Object.assign({
    method: 'sendMessage',
    chat_id: chatId,
    text: 'Sorry, I did not understand that. Send /start to open the store, or /help.',
  }, openAppButton);
}

async function telegramApi(botToken, method, payload, fetchImpl) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (!doFetch) throw new Error('telegramApi: no fetch available');
  const res = await doFetch('https://api.telegram.org/bot' + botToken + '/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) {
    throw new Error('Telegram API ' + method + ' failed: ' + (body.description || res.status));
  }
  return body.result;
}

// Owner-run setup: webhook + commands + Mini App menu button.
// Only called from scripts/setup-bot.js with env-provided token/URL.
async function setupBot(cfg, fetchImpl) {
  if (!cfg.botToken) throw new Error('BOT_TOKEN env is empty — owner must paste it in deployment env first');
  if (!cfg.publicUrl || !/^https:\/\//.test(cfg.publicUrl)) {
    throw new Error('PUBLIC_URL env must be the https deploy URL');
  }
  const results = {};
  results.me = await telegramApi(cfg.botToken, 'getMe', {}, fetchImpl);
  const webhook = { url: cfg.publicUrl + '/tg/webhook' };
  if (cfg.webhookSecret) webhook.secret_token = cfg.webhookSecret;
  results.webhook = await telegramApi(cfg.botToken, 'setWebhook', webhook, fetchImpl);
  results.commands = await telegramApi(cfg.botToken, 'setMyCommands', {
    commands: [
      { command: 'start', description: 'Open the store' },
      { command: 'orders', description: 'View your orders' },
      { command: 'id', description: 'Your Telegram ID' },
      { command: 'help', description: 'Help' },
    ],
  }, fetchImpl);
  results.menuButton = await telegramApi(cfg.botToken, 'setChatMenuButton', {
    menu_button: { type: 'web_app', text: 'Store', web_app: { url: cfg.publicUrl } },
  }, fetchImpl);
  return results;
}

module.exports = { verifyInitData, signInitDataForTest, buildBotReply, telegramApi, setupBot, STATUS_LABEL, statusLabel };
