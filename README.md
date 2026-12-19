# ANOTE OFFICIAL — Telegram Mini App store (Phase 2, local only)

Digital gift-card / top-up store Mini App + backend + bot skeleton.
Sky blue + white, phone-first. Brand name **ANOTE OFFICIAL** is the owner's
own brand name (owner decision 2026-12-19) — it does not claim any
Telegram affiliation, collaboration or verification, and there is no
verified badge anywhere in the UI or bot copy.

Bot username created by owner in @BotFather: **@anoteofficialbot**.
Token stays with the owner only.

**Status: money collection OFF, test deploy blocked on Vercel permission.**
2026-12-19: Vercel connector is connected (team `acme-f459`), but both
`create_project` (anote-official) and first `create_deployment` returned
403 "You don't have permission to create the project" — no project or
deployment was created, no live URL exists yet. `vercel.json` rewrites
(`/api/*`, `/tg/*` -> `api/index`) are ready, public demo admin defaults
OFF on Vercel (`DEMO_ADMIN` unset), and the JSON store on Vercel is
ephemeral (/tmp) — test only, real orders need a DB before launch.
Next: owner creates an empty Vercel project named `anote-official` in his
own phone browser (or grants project-create permission), then deployment
to that existing project can be retried; owner then pastes `BOT_TOKEN`
himself into project env (never chat), redeploy, `npm run setup-bot`,
test `/start` on @anoteofficialbot.

## Run locally

```bash
cd ~/workspace/giftstore-tg-bot
npm start            # node server.js, http://127.0.0.1:8931
npm test             # logic.test.js + server.test.js
```

Opening `index.html` directly (file://) still works as a local-storage demo.
Served by `server.js`, the Mini App uses the JSON API below.

## Modes

| | Demo mode (default) | Telegram mode |
|---|---|---|
| Trigger | `BOT_TOKEN` env empty | `BOT_TOKEN` env set by owner |
| API auth | Clearly-marked demo user (`Demo mode` pill in UI) | Telegram initData HMAC verified per request |
| Admin API | Open (local testing only) | Only `ADMIN_TELEGRAM_IDS` |
| Bot webhook | `POST /tg/webhook` → 501 `BOT_DEFERRED` | Live: `/start`, `/orders`, `/help` |

The bot token is **only ever read from the deployment environment**, where
the owner pastes it himself. It must never be sent in chat or committed.

## What's built

- **Mini App** (`index.html`) — Home/catalog, Telegram Premium checkout,
  Orders, Wallet, Profile, Admin. Server-served mode talks to the API with
  the Telegram `initData` header; prices/eligibility come from the server.
- **Backend** (`server.js`, zero dependencies) — static Mini App + JSON API:
  `GET /api/health`, `GET /api/catalog`, `GET /api/bootstrap`,
  `GET|POST /api/orders`, `POST /api/orders/:id/cancel`,
  `GET /api/admin/summary`, `GET /api/admin/orders`,
  `GET /api/admin/orders/:id/forward`,
  `POST /api/admin/orders/:id/status`, `POST /tg/webhook`.
- **Server-side enforcement** (`logic.js`, same code as UI + tests):
  first-purchase 70% OFF pre-applied **once per Telegram user id**
  (Monthly ₹319 → ₹95.70, Annual ₹2,399 → ₹719.70/year), ₹35,000 sponsor
  budget tracker with auto-stop, order lifecycle
  `pending_payment → paid → sent_to_team → delivered` (delivery note
  required), failed/cancelled/refunded releases budget + eligibility.
- **Other products** — Free Fire Diamonds (all servers), BGMI UC,
  Amazon Pay / Flipkart show "Price jald aa rahi hai", not buyable.
  No prices invented.
- **Bot skeleton** (`telegram.js`) — initData verification, pure
  `/start` `/orders` `/help` reply builder with Mini App button, and
  `setupBot()` (getMe + setWebhook + setMyCommands + menu button) run only
  via `scripts/setup-bot.js` after env is set. It refuses to run without
  `BOT_TOKEN` + `PUBLIC_URL` and prints the owner steps instead.
- **Storage** (`store.js`) — JSON file store (`data/orders.json`, atomic
  writes) behind a small `load()/save()` interface so Supabase can replace
  it later. **Production needs a real DB**: Render free has no persistent
  disk and Vercel's filesystem is ephemeral (`api/index.js` is only a
  serverless entry point; its `/tmp` store will not persist).
- **Config** (`config.js`, env-driven) — `BOT_NAME` (default
  `ANOTE OFFICIAL`), `BOT_USERNAME`, `BOT_TOKEN`, `TG_WEBHOOK_SECRET`,
  `PUBLIC_URL`, `ADMIN_TELEGRAM_IDS`, `NORMAL_DISCOUNT_PERCENT` (default 0,
  owner not decided), `SPONSOR_BUDGET_PAISE` (default ₹35,000),
  `PAYMENT_UPI_ID` / `PAYMENT_EXNPAY_LINK` / `PAYMENT_INSTRUCTIONS`
  (**empty by default = payment collection disabled**),
  `TEAM_DESTINATION` (empty = copy-paste forward text only), `DATA_FILE`,
  `PORT`.

## Tests

27 tests pass (`npm test`): the original 16 logic tests (prices, 70%
maths, budget 20 Annual = ₹33,586 / 21st gets no 70%, lifecycle, forward
text, empty payment setup) plus 11 server tests (demo bootstrap + prices,
API order lifecycle + delivery-note rule, failed/cancel release, order
validation, initData valid/tampered/stale, Telegram-mode auth + per-user
eligibility + admin restriction + budget auto-stop, webhook deferred
without token, webhook replies + secret with injected fake fetch,
setupBot refusal + fake-fetch setup calls, static brand/boundary checks).
No test calls the real Telegram API.

## Exact next owner step (bot token)

This is the step where the owner will be asked for the bot — **token never
goes in chat**:

1. Owner opens **@BotFather** in Telegram, sends `/newbot`, sets the name
   **ANOTE OFFICIAL**, then tries usernames in order:
   `AnoteOfficialBot` → `AnoteOfficialStoreBot` → `AnoteStoreBot`
   (whichever BotFather accepts; availability unknown until tried).
2. Owner tells us only the **accepted username** (public, safe to share).
3. After a deploy target exists, owner pastes the BotFather token
   **himself** into that deployment's Environment Variables as `BOT_TOKEN`
   (plus `PUBLIC_URL`, `ADMIN_TELEGRAM_IDS`, `TG_WEBHOOK_SECRET`) — or via
   a Secure Vault card if that route is chosen. Never in chat, never in git.
4. Redeploy, then run `node scripts/setup-bot.js` (or `npm run setup-bot`)
   to set webhook + commands + Mini App menu button, and test `/start`.

## Pending before any real launch

1. Bot creation above (username + owner-pasted `BOT_TOKEN` in env).
2. Deploy target (Vercel/Render) + real DB replacing the JSON store.
3. Price lists for Free Fire Diamonds, BGMI UC, Amazon Pay / Flipkart.
4. Normal (non-first-purchase) discount %.
5. Payment route (UPI ID / EXN Pay link) + how payment is verified before
   an order is marked paid. Collection stays disabled until then.
6. Supplier/fulfilment source per product + team destination for orders.
7. Sponsor verification in writing (budget/settlement terms) — the ₹35,000
   figure and sponsorship are owner-claimed, not verified.

## Boundaries kept

Sky blue + white only; no verified badge; no official-collaboration,
affiliation or sponsorship claim anywhere ("OFFICIAL" is only part of the
owner's brand name); no secret promo code; no invented prices or payment
details; no public deploy; no real money collection.
