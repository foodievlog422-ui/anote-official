// Owner-run bot setup. Run AFTER deploying, with env set in the deployment:
//   BOT_TOKEN   — pasted by the OWNER himself into deployment env (never chat)
//   PUBLIC_URL  — https URL of the deployed Mini App
//   TG_WEBHOOK_SECRET (optional, recommended)
// This script refuses to call Telegram if either value is missing.
'use strict';

const { loadConfig } = require('../config.js');
const { setupBot } = require('../telegram.js');

async function main() {
  const cfg = loadConfig();
  if (!cfg.botToken || !cfg.publicUrl) {
    console.error([
      'Bot setup abhi nahi chal sakta — env missing hai.',
      '',
      'Owner ke steps:',
      '1. Telegram me @BotFather kholo, /newbot bhejo, bot ka naam + username banao.',
      '2. BotFather jo token de, use CHAT ME MAT BHEJO.',
      '3. Deployment (Vercel/Render) ke Environment Variables me khud paste karo:',
      '   BOT_TOKEN=<token>   PUBLIC_URL=https://<deploy-url>',
      '   ADMIN_TELEGRAM_IDS=<apni numeric Telegram id>',
      '4. Redeploy karo, phir ye script chalao: node scripts/setup-bot.js',
    ].join('\n'));
    process.exit(1);
  }
  const results = await setupBot(cfg);
  console.log('Bot setup ho gaya:', '@' + (results.me && results.me.username));
  console.log('Webhook:', cfg.publicUrl + '/tg/webhook');
  console.log('Commands + Mini App menu button set ho gaye.');
}

main().catch((e) => { console.error('Setup fail:', e.message); process.exit(1); });
