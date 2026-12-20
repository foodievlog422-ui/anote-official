// ANOTE OFFICIAL server config — everything owner-supplied comes from env vars.
// Secrets (BOT_TOKEN) are ONLY read from the deployment environment, where
// the owner pastes them himself. Never put a token in code, chat, or git.
'use strict';

const path = require('path');

function intOr(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function loadConfig(env) {
  const e = env || process.env;
  return {
    port: intOr(e.PORT, 8931),
    // Owner brand name (2026-12-19). Username pending BotFather check.
    botName: (e.BOT_NAME || 'ANOTE OFFICIAL').trim() || 'ANOTE OFFICIAL',
    botUsername: (e.BOT_USERNAME || '').trim().replace(/^@/, ''),
    // Set only in deployment env by the owner himself. Empty = demo mode.
    botToken: (e.BOT_TOKEN || '').trim(),
    webhookSecret: (e.TG_WEBHOOK_SECRET || '').trim(),
    publicUrl: (e.PUBLIC_URL || '').trim().replace(/\/+$/, ''), // https deploy URL, pending
    // Demo-mode admin is for LOCAL testing only. Public test deploys set
    // DEMO_ADMIN=0 so strangers cannot use the Admin API before BOT_TOKEN.
    demoAdmin: e.DEMO_ADMIN !== '0',
    // Comma-separated Telegram numeric ids allowed into Admin API.
    adminTelegramIds: (e.ADMIN_TELEGRAM_IDS || '')
      .split(',').map((s) => s.trim()).filter(Boolean),
    // Pricing config (logic.js defaults: first purchase 70%, budget Rs.35,000).
    normalDiscountPercent: intOr(e.NORMAL_DISCOUNT_PERCENT, 0), // owner not decided yet
    sponsorBudgetPaise: intOr(e.SPONSOR_BUDGET_PAISE, 3500000),
    // Payment via EXN Pay (NexaBattle payment API). Collection stays OFF
    // until the owner pastes his merchant API key (ep_live_...) into the
    // deployment env himself — never in chat, never in code/git.
    payment: {
      // EXNPAY_* primary; TRANZUPI_* accepted too — that is the env naming
      // the NexaBattle tournament app uses for the same EXN Pay gateway,
      // so the same values can be copied across deployments.
      apiKey: (e.EXNPAY_API_KEY || e.TRANZUPI_API_KEY || '').trim(),
      baseUrl: (e.EXNPAY_BASE_URL || e.TRANZUPI_BASE_URL || 'https://exn-pay.onrender.com').trim().replace(/\/+$/, ''),
      webhookSecret: (e.EXNPAY_WEBHOOK_SECRET || e.TRANZUPI_WEBHOOK_SECRET || '').trim(),
      instructions: (e.PAYMENT_INSTRUCTIONS || '').trim(),
    },
    // Where forwarded orders go (e.g. team group link/handle). Pending owner.
    teamDestination: (e.TEAM_DESTINATION || '').trim(),
    // Local JSON store. Production needs a real DB (see README):
    // Render free / Vercel filesystems are not persistent.
    dataFile: e.DATA_FILE || path.join(__dirname, 'data', 'orders.json'),
  };
}

module.exports = { loadConfig };
