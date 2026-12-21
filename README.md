# ANOTE OFFICIAL — Telegram Mini App store (Phase 2, local only)

Digital gift-card / top-up store Mini App + backend + bot skeleton.
Sky blue + white, phone-first. Brand name **ANOTE OFFICIAL** is the owner's
own brand name (owner decision 2026-12-19) — it does not claim any
Telegram affiliation, collaboration or verification, and there is no
verified badge anywhere in the UI or bot copy.

Bot username created by owner in @BotFather: **@anoteofficialbot**.
Token stays with the owner only.

**Status: LIVE at https://anote-official.vercel.app** (Vercel team
foodievlog422-3637, repo foodievlog422-ui/anote-official, auto-deploy on
push to main). Bot @anoteofficialbot connected (webhook + commands +
Store menu button). English-only premium multi-colour Mini App with
opening animation. **Money collection is ON** (EXN Pay direct payment +
optional wallet, minimum deposit ₹149) and the **persistent Supabase
store is live** — verified 2026-12-20 via `/api/health?deep=1`:
`paymentReady:true, storeKind:"supabase", persistent:true, storeOk:true`.
Admin is set via `ADMIN_TELEGRAM_IDS`. A paid order also sends the admin
a Telegram alert (best-effort; alert failure never fails a payment) —
live since 2026-12-20.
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
  `POST /api/admin/orders/:id/approve`, `POST /api/admin/orders/:id/reject`,
  `POST /api/admin/orders/:id/status`, `POST /tg/webhook`,
  `GET /api/wallet`, `POST /api/wallet/deposit`,
  `POST /api/wallet/deposits/:id/pay`, `POST /api/wallet/deposits/:id/status`,
  `POST /api/orders/:id/pay-wallet`.
- **Server-side enforcement** (`logic.js`, same code as UI + tests):
  first-purchase 70% OFF pre-applied **once per Telegram user id**
  (Half Yearly ₹1,199.50 → **₹429 fixed first-purchase price for everyone**, Yearly ₹2,399 → ₹719.70/year; Monthly plan removed 2026-12-20, Half Yearly = half of Yearly), ₹35,000 sponsor
  budget tracker with auto-stop, order lifecycle
  `pending_payment → paid → approved → delivered` (owner delivers within
  7 days of approval; delivery note required) or `paid → rejected`
  (EXN-Pay-paid = manual refund pending, no refund API; wallet-paid =
  balance refunded automatically).
  **Wallet deposit is optional** (owner 2026-12-20, **minimum ₹149**):
  customers can pay directly per order on the EXN Pay page — deposit is
  never a purchase gate — or add money in the Wallet tab and pay from
  balance.
  Failed/cancelled/refunded/rejected releases budget + first-purchase
  eligibility; approve/reject are idempotent and paid-only.
- **Other products** — Free Fire Diamonds (all servers), BGMI UC,
  Amazon Pay / Flipkart show "Price coming soon", not buyable.
  No prices invented.
- **Bot skeleton** (`telegram.js`) — initData verification, pure
  `/start` `/orders` `/help` reply builder with Mini App button, and
  `setupBot()` (getMe + setWebhook + setMyCommands + menu button) run only
  via `scripts/setup-bot.js` after env is set. It refuses to run without
  `BOT_TOKEN` + `PUBLIC_URL` and prints the owner steps instead.
- **Storage** (`store.js`, async `load()/save()` interface) — Supabase/
  Postgres in production: the whole `{ orders, wallets, deposits }` state
  is one JSONB row (`public.anote_state`, `id='main'`, setup SQL in
  `sql/001_anote_state.sql`) read/written with plain `fetch` to the
  PostgREST REST API, zero new dependencies. Saves are compare-and-swap
  on a `version` column, so two serverless instances can never silently
  overwrite each other's wallet/order updates (the loser gets
  `STORE_CONFLICT` and retries); API requests also serialize within one
  instance. Without Supabase env it falls back to the local JSON file
  (`data/orders.json`, atomic writes) for dev/demo — that file is
  ephemeral on Vercel/Render free, so **production Vercel + payment
  ready + no Supabase env = fail closed**: every state/money route
  returns 503 `STORE_NOT_PERSISTENT` (static page, `/api/health` and
  `/api/catalog` stay up). `/api/health` reports `storeKind` +
  `persistent`; `/api/health?deep=1` also proves the store is reachable
  (`storeOk`) without exposing any data.
- **Config** (`config.js`, env-driven) — `BOT_NAME` (default
  `ANOTE OFFICIAL`), `BOT_USERNAME`, `BOT_TOKEN`, `TG_WEBHOOK_SECRET`,
  `PUBLIC_URL`, `ADMIN_TELEGRAM_IDS`, `NORMAL_DISCOUNT_PERCENT` (default 0,
  owner not decided), `SPONSOR_BUDGET_PAISE` (default ₹35,000),
  `EXNPAY_API_KEY` / `EXNPAY_BASE_URL` (default
  `https://exn-pay.vercel.app`; on 429/5xx/network the client falls back
  through configured base -> `https://exn-pay.vercel.app` ->
  `https://exn-pay.onrender.com`, because the Render host's edge limiter
  429s even `/health` while the Vercel deployment of the same EXN Pay
  stays up) / `EXNPAY_WEBHOOK_SECRET`
  (**no API key = payment collection disabled**; `TRANZUPI_API_KEY` /
  `TRANZUPI_BASE_URL` / `TRANZUPI_WEBHOOK_SECRET` are accepted as aliases
  — that is the naming the NexaBattle tournament app uses for the same
  EXN Pay gateway), `PAYMENT_INSTRUCTIONS`,
  `TEAM_DESTINATION` (empty = copy-paste forward text only), `DATA_FILE`,
  `PORT`, and the persistent store: `ANOTE_SUPABASE_URL` +
  `ANOTE_SUPABASE_SERVICE_ROLE_KEY` (plain `SUPABASE_URL` +
  `SUPABASE_SERVICE_ROLE_KEY` also accepted; both must be set, one alone
  counts as not configured) and optional `ANOTE_SUPABASE_TABLE`
  (default `anote_state`, must match the SQL file). The service-role key
  is server-side only — set it in the Vercel env, never in chat or git.

## Payment — EXN Pay (NexaBattle payment API)

Same gateway the NexaBattle tournament app uses. Flow:

1. Checkout creates the ANOTE order (`pending_payment`, first-purchase
   subsidy reserved), then `POST {EXNPAY_BASE_URL}/api/create-order`
   (form: `user_token`, `amount` in rupees, `order_id` = ANOTE order id,
   `webhook_url`, `redirect_url`). The Mini App opens
   `result.payment_url` and tells the customer to pay the **exact
   `charged_amount`** shown on the payment page (a few unique paise may
   be added for auto-verification).
2. If payment-page creation fails, the order stays `pending_payment`
   with a clear error; **Pay now** in the Orders tab retries
   (create-order is idempotent per order id).
3. `POST /api/exnpay/webhook` receives the form verdict
   (`status=SUCCESS|FAILURE`), verifies `x-exnpay-signature`
   (HMAC-SHA256 `'<timestamp>.<raw body>'`, 5-minute window) when
   `EXNPAY_WEBHOOK_SECRET` is set, checks the amount, and marks the
   order `paid` (first purchase consumed) or `failed` (eligibility and
   budget released). Idempotent on redelivery; replies `200 OK`.
4. Fallback: **I have paid — check status** in Orders calls
   `POST /api/orders/:id/payment-status`, which asks EXN Pay
   `/api/check-order-status` and applies the same verdict.
5. **Wallet deposit** (optional, minimum ₹149): Wallet tab → Add money
   (₹149/₹299/₹499 presets or custom amount; below ₹149 rejected in UI
   and server with "Minimum wallet deposit is ₹149") creates a deposit
   `WALLET-…` + EXN Pay order for that amount. Webhook SUCCESS / status
   poll SUCCESS credits the balance **exactly once**; FAILURE credits
   nothing. Checkout offers **Pay with wallet** when balance covers the
   payable amount (deducts, order `paid`, `paymentMethod: 'wallet'`,
   then the same Approve/Reject flow); insufficient balance shows the
   shortfall and direct EXN Pay stays available. Rejecting a
   wallet-paid order refunds the balance automatically; rejecting an
   EXN-Pay-paid order stays manual-refund-pending. EXN Pay calls retry
   transient 429/5xx/network failures twice (1.5s/4s backoff,
   `Retry-After` honoured up to 10s; 4xx never retried) and a persistent
   rate limit shows "Payment service is busy — please wait a minute and
   tap Pay now". Re-tapping Add money reuses the same pending deposit
   (same user + amount) instead of stacking duplicates; unpaid deposits
   expire after 30 minutes (a late SUCCESS still credits).
6. `paymentReady` (health/bootstrap) is true **only** when
   `EXNPAY_API_KEY` (or `TRANZUPI_API_KEY`) is set. The key/secret are
   server-side only and never sent to the Mini App.

### Setup — Muse handles it, owner only tests

Owner decision 2026-12-20: use the same EXN Pay system as the
tournament app; he will not do setup steps himself. So Muse does the
merchant/key setup in the browser afterwards: ensure an ANOTE merchant
exists on EXN Pay (https://exn-pay.vercel.app) with an active plan,
UPI + receipt Gmail set in its dashboard, then set `EXNPAY_API_KEY`,
`EXNPAY_WEBHOOK_SECRET` and webhook URL
`https://anote-official.vercel.app/api/exnpay/webhook` in the Vercel
project env and redeploy. Keys never go in chat or git. Owner's only
step: test a real small order end-to-end and confirm delivery.

## Tests

60 tests pass (`npm test`): store tests (fake PostgREST: insert/CAS
conflict/insert race/env selection, no real network) plus logic tests (prices, 70% maths, budget,
lifecycle, forward text, payment gating + key non-exposure, wallet
deposit minimum/credit-once/wallet-pay/reject-refund) plus server
tests (bootstrap/prices, order lifecycle, initData auth, Telegram
webhook, static design checks) plus EXN Pay + wallet API tests with
injected fake fetch (checkout, webhook, status poll, deposit credit,
wallet checkout, insufficient balance, reject refunds).
No test calls the real Telegram or EXN Pay APIs.

## Pending before real launch

1. EXN Pay merchant/key env setup by Muse (above) + owner test order.
2. Switch on the persistent store live: run `sql/001_anote_state.sql`
   once in the Supabase SQL Editor (idempotent; RLS on, no policies,
   `grant all ... to service_role`), set `ANOTE_SUPABASE_URL` +
   `ANOTE_SUPABASE_SERVICE_ROLE_KEY` in the Vercel project env
   (Production), redeploy, then verify `/api/health?deep=1` shows
   `storeKind:"supabase"`, `persistent:true`, `storeOk:true`,
   `paymentReady:true` — and re-check after a wallet deposit that the
   balance survives. Until then production fails closed (above), so do
   this before announcing/public launch. Note: any orders/wallets in the
   old ephemeral /tmp store are NOT migrated (they were never durable).
3. Price lists for Free Fire Diamonds, BGMI UC, Amazon Pay / Flipkart.
4. Normal (non-first-purchase) discount %.
5. Supplier/fulfilment source per product + team destination for orders.
6. Sponsor verification in writing (budget/settlement terms) — the
   ₹35,000 figure and sponsorship are owner-claimed, not verified.

## Boundaries kept

No verified badge / blue tick; no Telegram official-collaboration,
affiliation or sponsorship claim anywhere ("OFFICIAL" is only part of
the owner's brand name, shown as ANOTE OFFICIAL / OFFICIAL STORE); no
secret promo code; no invented prices, supplier or payment details;
money collection stays OFF until the EXN Pay key env is set and the
owner confirms delivery on a test order.

## FF / BGMI prices + offer rule (2026-12-20)

Owner rule interpretation: Free Fire / BGMI top-up + membership first-purchase
70% OFF applies only when payable AFTER discount is at least ₹199
(minimum purchase ₹199). Smaller packs sell at normal price with a clear
message to choose a bigger pack. Telegram Premium offer unchanged
(₹429 / ₹719.70). **Universal minimum order amount ₹369** (owner 2026-12-20): no order payable below ₹369 for any user/order — discounted prices clamp up to ₹369 (Amazon/Flipkart ₹1,000 voucher first purchase is ₹369, not ₹300; special 85% never below ₹369; that customer's Yearly special is ₹999 since 2026-12-21, direct without promo code), and packs whose normal price is below ₹369 are blocked with "Minimum order amount is ₹369 — please choose a bigger pack". Wallet deposit minimum stays ₹149. **Promo code** (owner 2026-12-21): checkout promo box, server-validated; `ORDER15` = Telegram Premium Yearly fixed ₹999 for anyone with the code, overrides other discounts for that plan; invalid/wrong-product codes show a clear English error and never change the price. Promo shown in order summary, Orders and Admin.

| Product | Plans (list price) |
|---|---|
| Free Fire Diamonds | 100 ₹80 · 310 ₹250 · 520 ₹400 · 1,060 ₹800 · 2,180 ₹1,600 · 5,600 ₹4,000 |
| Free Fire Membership | Weekly Lite ₹49 · Weekly ₹159 · Monthly ₹799 |
| BGMI UC | 60+6 ₹75 · 300+60 ₹380 · 600+120 ₹750 · 1,500+450 ₹1,900 · 3,000+1,050 ₹3,800 · 6,000+2,400 ₹7,500 |
| BGMI Membership | Prime ₹89/mo · Prime Plus ₹449/mo |

Sources checked 2026-12-20:
- FF diamonds + weekly ₹159: https://www.appsapk.com/free-fire-max-top-up-india/ and https://freefirehub.com/diamonds
- FF memberships Weekly Lite ₹49 / Weekly ₹159 / Monthly ₹799: https://www.maxinsupport.shop/2026/11/free-fire-max-membership-offers-monthly-weekly-lite-guide.html
- BGMI UC packs: https://www.stanshop.co/blog/bgmi-uc-price-in-india and https://app.gamecreds.in/topup/bgmi
- BGMI Prime ₹89 / Prime Plus ₹449 (Krafton App Store listing): https://apps.apple.com/in/app/bgmi-air/id6762590312

Unpaid checkout = "Payment pending — order not placed yet": hidden from
Admin actionable list, cannot be marked paid/approved/delivered by admin,
auto-expires after 30 minutes releasing budget reserve + eligibility,
customer can cancel. Order is placed only after confirmed payment
(EXN Pay webhook/status or wallet deduction).
