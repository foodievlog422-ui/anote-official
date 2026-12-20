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
    // Local JSON store fallback. Render free / Vercel filesystems are not
    // persistent, so production must use the Supabase store below.
    dataFile: e.DATA_FILE || path.join(__dirname, 'data', 'orders.json'),
    // Persistent store (Supabase/Postgres REST, see store.js +
    // sql/001_anote_state.sql). ANOTE_-prefixed names win so this app can
    // share a Vercel project env with other apps; plain SUPABASE_* works
    // too. The service_role key is server-side only — owner pastes it
    // into the deployment env himself, never in chat or git. Both URL and
    // key must be set; one alone counts as not configured.
    store: {
      supabaseUrl: (e.ANOTE_SUPABASE_URL || e.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
      supabaseServiceRoleKey: (e.ANOTE_SUPABASE_SERVICE_ROLE_KEY ||
        e.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
      // Table name must match sql/001_anote_state.sql (default anote_state).
      table: (e.ANOTE_SUPABASE_TABLE || 'anote_state').trim() || 'anote_state',
    },
    // Vercel sets VERCEL=1 and VERCEL_ENV=production|preview|development.
    // server.js fails closed on production Vercel when payment is ready
    // but no persistent store is configured.
    isVercel: Boolean(e.VERCEL),
    vercelEnv: (e.VERCEL_ENV || '').trim(),
  };
}

module.exports = { loadConfig };
