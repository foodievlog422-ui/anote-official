// ANOTE OFFICIAL — pricing, first-purchase offer, sponsor budget, order flow.
// Pure, testable, no DOM / no network. Works in browser (window.AnoteLogic)
// and in Node (module.exports) so the exact code the UI uses is what tests prove.
//
// Money is handled in integer paise to avoid float rounding surprises.

(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.AnoteLogic = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const CONFIG = {
    // Owner decision 2026-12-19: 70% OFF, pre-applied, first purchase only.
    firstPurchaseDiscountPercent: 70,
    // Normal (2nd order onwards) discount is NOT decided yet.
    // Default 0 = full price. Change this one value when owner decides.
    normalDiscountPercent: 0,
    // Sponsor budget claimed received by owner 2026-12-19 (proof not shown).
    // Every first-purchase order reserves/consumes its discount subsidy from
    // this budget; the offer auto-stops when the remainder cannot cover it.
    // Admin view only — never show the remaining budget to customers.
    sponsorBudgetPaise: 3500000, // Rs.35,000
    // Owner decision 2026-12-20: wallet deposit minimum Rs.149. Deposit is
    // OPTIONAL — direct EXN Pay per order stays available, never a gate.
    minWalletDepositPaise: 14900,
    // Owner 2026-12-20: FF/BGMI first-purchase 70% OFF only when payable
    // AFTER discount >= Rs.199 (minimum purchase). Premium unchanged.
    gameOfferMinPayablePaise: 19900,
    pendingPaymentExpiryMs: 30*60*1000,
    // Owner 2026-12-20 universal rule: no order payable below Rs.369,
    // any user, any order number, after any discount. Discounted prices
    // clamp UP to Rs.369; packs whose normal price is below Rs.369 are
    // blocked (never silently charged Rs.369 for a small pack).
    minOrderPayablePaise: 36900,
  };
  const MIN_WALLET_DEPOSIT_PAISE = CONFIG.minWalletDepositPaise;
  const MIN_ORDER_PAYABLE_PAISE = CONFIG.minOrderPayablePaise;
  const MIN_ORDER_MESSAGE = 'Minimum order amount is ₹369 — please choose a bigger pack';

  // Promo codes (owner 2026-12-21): ORDER15 = Telegram Premium Yearly
  // fixed Rs.999. Anyone with the code can use it; it overrides other
  // discounts for that plan. Server validates on every order.
  const PROMO_CODES = {
    ORDER15: { code: 'ORDER15', planId: 'premium-annual', payablePaise: 99900,
      label: 'Promo code ORDER15 applied — Yearly Premium ₹999' },
  };
  function normalizePromoCode(code) {
    return String(code || '').trim().toUpperCase();
  }
  function validatePromoCode(planId, code) {
    const normalized = normalizePromoCode(code);
    if (!normalized) return { ok: false, reason: 'empty', message: 'Enter a promo code.' };
    const promo = PROMO_CODES[normalized];
    if (!promo) {
      return { ok: false, reason: 'invalid',
        message: 'Invalid promo code. Please check the code and try again.' };
    }
    if (promo.planId !== planId) {
      return { ok: false, reason: 'wrong_product',
        message: 'This promo code is valid only for Telegram Premium Yearly.' };
    }
    return { ok: true, reason: 'ok', promo };
  }

  // Payment collection stays DISABLED until the owner pastes his EXN Pay
  // merchant API key into deployment env. Never invent a value here, and
  // NEVER return the key/secret to the client — this shape is public.
  const PAYMENT_CONFIG = {
    apiKey: '',
    instructions: '',
  };

  function paymentSetup(config) {
    const cfg = Object.assign({}, PAYMENT_CONFIG, config || {});
    const ready = Boolean(cfg.apiKey && String(cfg.apiKey).trim());
    return {
      ready,
      provider: ready ? 'exnpay' : null,
      instructions: cfg.instructions || '',
    };
  }

  // Prices researched 2026-12-20 (India): FF diamonds/memberships and
  // BGMI UC/Prime — sources in README. Premium owner-confirmed.
  const CATALOG = [
    { id:'tg-premium',category:'telegram',name:'Telegram Premium',tag:'TG',note:'Gift delivery to your username',buyable:true,deliveryLabel:'Delivery target — username to receive Premium',deliveryPlaceholder:'@username',plans:[
      {id:'premium-half-yearly',label:'Half Yearly',period:'6 months',pricePaise:119950,fixedFirstPurchasePayablePaise:42900},
      {id:'premium-annual',label:'Yearly',period:'year',pricePaise:239900}]},
    { id:'ff-diamonds',category:'freefire',name:'Free Fire Diamonds',tag:'FF',note:'UID top-up · All servers',buyable:true,gameOfferMin:true,deliveryLabel:'Free Fire UID + server (e.g. 123456789 · India)',deliveryPlaceholder:'UID · Server',plans:[
      {id:'ff-100',label:'100 Diamonds',pricePaise:8000},{id:'ff-310',label:'310 Diamonds',pricePaise:25000},
      {id:'ff-520',label:'520 Diamonds',pricePaise:40000},{id:'ff-1060',label:'1,060 Diamonds',pricePaise:80000},
      {id:'ff-2180',label:'2,180 Diamonds',pricePaise:160000},{id:'ff-5600',label:'5,600 Diamonds',pricePaise:400000}]},
    { id:'ff-membership',category:'freefire',name:'Free Fire Membership',tag:'FF',note:'Weekly / Monthly · UID delivery',buyable:true,gameOfferMin:true,deliveryLabel:'Free Fire UID + server (e.g. 123456789 · India)',deliveryPlaceholder:'UID · Server',plans:[
      {id:'ff-weekly-lite',label:'Weekly Lite Membership',pricePaise:4900},
      {id:'ff-weekly',label:'Weekly Membership',pricePaise:15900},
      {id:'ff-monthly',label:'Monthly Membership',pricePaise:79900}]},
    { id:'bgmi-uc',category:'bgmi',name:'BGMI UC',tag:'UC',note:'Player ID top-up',buyable:true,gameOfferMin:true,deliveryLabel:'BGMI Player ID',deliveryPlaceholder:'Player ID',plans:[
      {id:'bgmi-66',label:'60 + 6 Bonus UC',pricePaise:7500},{id:'bgmi-360',label:'300 + 60 Bonus UC',pricePaise:38000},
      {id:'bgmi-720',label:'600 + 120 Bonus UC',pricePaise:75000},{id:'bgmi-1950',label:'1,500 + 450 Bonus UC',pricePaise:190000},
      {id:'bgmi-4050',label:'3,000 + 1,050 Bonus UC',pricePaise:380000},{id:'bgmi-8400',label:'6,000 + 2,400 Bonus UC',pricePaise:750000}]},
    { id:'bgmi-membership',category:'bgmi',name:'BGMI Membership',tag:'UC',note:'Prime / Prime Plus · Player ID delivery',buyable:true,gameOfferMin:true,deliveryLabel:'BGMI Player ID',deliveryPlaceholder:'Player ID',plans:[
      {id:'bgmi-prime',label:'Prime (1 Month)',pricePaise:8900},
      {id:'bgmi-prime-plus',label:'Prime Plus (1 Month)',pricePaise:44900}]},
    { id:'amazon-pay',category:'giftcards',name:'Amazon Pay Gift Card',tag:'AP',note:'₹1,000 voucher — ₹369 on first purchase',buyable:true,gameOfferMin:true,deliveryLabel:'Email or Telegram username for voucher code delivery',deliveryPlaceholder:'Email or @username',plans:[
      {id:'amazon-1000',label:'₹1,000 Gift Voucher',pricePaise:100000}]},
    { id:'flipkart',category:'giftcards',name:'Flipkart Gift Card',tag:'FK',note:'₹1,000 voucher — ₹369 on first purchase',buyable:true,gameOfferMin:true,deliveryLabel:'Email or Telegram username for voucher code delivery',deliveryPlaceholder:'Email or @username',plans:[
      {id:'flipkart-1000',label:'₹1,000 Gift Voucher',pricePaise:100000}]},
  ];

  // Owner flow 2026-12-20: customer pays directly per order (NO wallet
  // top-up gate). A paid order waits for owner Approve/Reject. Approved =
  // owner delivers within 7 days, then marks Delivered. Rejected = manual
  // refund by owner (EXN Pay has no refund API), budget + first-purchase
  // eligibility released. 'sent_to_team' is legacy only.
  const ORDER_STATUSES = ['pending_payment', 'paid', 'approved', 'rejected', 'sent_to_team', 'delivered', 'refunded', 'failed', 'cancelled'];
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
  // Statuses that hold sponsor-budget subsidy (reserved or consumed).
  // Rejected releases it, like failed/refunded.
  const BUDGET_HOLDING = ['pending_payment', 'paid', 'approved', 'sent_to_team', 'delivered'];
  // Statuses that block a second first-purchase offer for the same user.
  const OFFER_BLOCKING = ['pending_payment', 'paid', 'approved', 'sent_to_team', 'delivered'];
  const TRANSITIONS = {
    pending_payment: ['paid', 'failed', 'cancelled', 'refunded'],
    paid: ['approved', 'rejected', 'refunded'],
    approved: ['delivered', 'refunded'],
    rejected: ['refunded'],
    sent_to_team: ['delivered', 'refunded'],
    delivered: ['refunded'],
    refunded: [], failed: [], cancelled: [],
  };

  function findPlan(planId) {
    for (const product of CATALOG) {
      const plan = product.plans.find((p) => p.id === planId);
      if (plan) return { product, plan };
    }
    return null;
  }

  function priceFor(plan, eligible, config, percentOverride) {
    const cfg = Object.assign({}, CONFIG, config || {});
    if (!plan || typeof plan.pricePaise !== 'number') {
      throw new Error('priceFor: plan with numeric pricePaise is required');
    }
    const percent = typeof percentOverride === 'number' ? percentOverride
      : eligible ? cfg.firstPurchaseDiscountPercent : cfg.normalDiscountPercent;
    // Owner 2026-12-20: Half Yearly Premium first-purchase price is fixed
    // Rs.429 for everyone (owner 2026-12-20, was Rs.369).
    if (typeof percentOverride !== 'number' && eligible &&
        typeof plan.fixedFirstPurchasePayablePaise === 'number') {
      const payablePaise = plan.fixedFirstPurchasePayablePaise;
      const discountPaise = plan.pricePaise - payablePaise;
      return {
        basePaise: plan.pricePaise,
        discountPercent: Math.round((discountPaise / plan.pricePaise) * 100),
        discountPaise,
        payablePaise,
        firstPurchaseApplied: true,
        specialOfferApplied: false,
        fixedFirstPurchasePrice: true,
      };
    }
    const discountPaise = Math.round((plan.pricePaise * percent) / 100);
    return {
      basePaise: plan.pricePaise,
      discountPercent: percent,
      discountPaise,
      payablePaise: plan.pricePaise - discountPaise,
      firstPurchaseApplied: typeof percentOverride !== 'number' && Boolean(eligible) && percent > 0,
      specialOfferApplied: false,
    };
  }

  // ---- State -------------------------------------------------------------
  // state = { firstPurchaseUsed, orders: [...],
  //           wallets: { telegramUserId: balancePaise },
  //           deposits: [{ id, telegramUserId, amountPaise, status }] }
  // Deposit status: pending -> credited (EXN Pay SUCCESS, exactly once)
  //                              \-> failed   (EXN Pay FAILURE, no credit)
  //                              \-> expired  (unpaid for 30+ minutes;
  //                                            a late SUCCESS still credits)
  function createState() {
    return { firstPurchaseUsed: false, orders: [], wallets: {}, deposits: [],
      specialOffers: {}, apologyGrants: {}, yearly649Grants: {}, ownerCopyGrants: {},
      broadcasts: {}, manualCredits: {}, voiceGrants: {} };
  }

  function ordersOf(state) {
    return state && Array.isArray(state.orders) ? state.orders : [];
  }
  function walletsOf(state) {
    return state && state.wallets && typeof state.wallets === 'object' ? state.wallets : {};
  }
  function depositsOf(state) {
    return state && Array.isArray(state.deposits) ? state.deposits : [];
  }
  function specialOffersOf(state) {
    return state && state.specialOffers && typeof state.specialOffers === 'object'
      ? state.specialOffers : {};
  }
  function apologyGrantsOf(state) {
    return state && state.apologyGrants && typeof state.apologyGrants === 'object'
      ? state.apologyGrants : {};
  }
  function yearly649GrantsOf(state) {
    return state && state.yearly649Grants && typeof state.yearly649Grants === 'object'
      ? state.yearly649Grants : {};
  }
  function ownerCopyGrantsOf(state) {
    return state && state.ownerCopyGrants && typeof state.ownerCopyGrants === 'object'
      ? state.ownerCopyGrants : {};
  }
  function broadcastsOf(state) {
    return state && state.broadcasts && typeof state.broadcasts === 'object'
      ? state.broadcasts : {};
  }
  function voiceGrantsOf(state) {
    return state && state.voiceGrants && typeof state.voiceGrants === 'object'
      ? state.voiceGrants : {};
  }
  function manualCreditsOf(state) {
    return state && state.manualCredits && typeof state.manualCredits === 'object'
      ? state.manualCredits : {};
  }
  // Unused per-user special offer (e.g. 85% apology offer). A pending
  // special-offer order reserves it so it cannot be used twice at once;
  // failed/cancelled/rejected orders release it (see setOrderStatus).
  function specialOfferFor(state, userId) {
    if (userId == null) return null;
    const offer = specialOffersOf(state)[String(userId)];
    if (!offer || offer.used || !(offer.percent > 0)) return null;
    const reserved = ordersOf(state).some((o) => o.specialOfferApplied &&
      OFFER_BLOCKING.includes(o.status) &&
      String(o.telegramUserId) === String(userId));
    if (reserved) return null;
    // Owner 2026-12-21: this customer's Yearly fixed special price is
    // now Rs.999 (was Rs.649). Upgrade legacy stored grants on read so
    // the live DB state shows/charges Rs.999 without a manual migration.
    if (offer.fixedPricePlanId === 'premium-annual' &&
        offer.fixedPayablePaise === 64900) {
      return Object.assign({}, offer, { fixedPayablePaise: 99900,
        reason: 'yearly-999-special' });
    }
    return offer;
  }
  function walletBalancePaise(state, userId) {
    const bal = walletsOf(state)[String(userId)];
    return typeof bal === 'number' && bal > 0 ? bal : 0;
  }
  function validateWalletDeposit(amountPaise) {
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      return { ok: false, message: 'Enter a valid deposit amount.' };
    }
    if (amountPaise < MIN_WALLET_DEPOSIT_PAISE) {
      return { ok: false, message: 'Minimum wallet deposit is ₹149' };
    }
    return { ok: true, message: '' };
  }

  // userId (Telegram numeric id) is optional: omitted = legacy single-user
  // prototype behaviour. When given, eligibility is per that user only,
  // while the sponsor budget below still counts every user's orders.
  function isFirstPurchaseEligible(state, userId) {
    // Eligible unless a first-purchase order is pending or already paid.
    // Failed / cancelled / refunded orders do NOT consume the offer.
    return !ordersOf(state).some(
      (o) => o.firstPurchaseApplied && OFFER_BLOCKING.includes(o.status) &&
        (userId == null || String(o.telegramUserId) === String(userId))
    );
  }

  function budgetSummary(state, config) {
    const cfg = Object.assign({}, CONFIG, config || {});
    const heldPaise = ordersOf(state)
      .filter((o) => (o.firstPurchaseApplied || o.specialOfferApplied || o.promoApplied) && BUDGET_HOLDING.includes(o.status))
      .reduce((sum, o) => sum + (o.discountPaise || 0), 0);
    return {
      budgetPaise: cfg.sponsorBudgetPaise,
      heldPaise,
      remainingPaise: cfg.sponsorBudgetPaise - heldPaise,
    };
  }

  // Can the 70% offer apply to this plan right now (user + budget)?
  function canApplyFirstPurchase(state, plan, config, userId, product) {
    if (!isFirstPurchaseEligible(state, userId)) return { ok: false, reason: 'already_used' };
    const cfg0 = Object.assign({}, CONFIG, config || {});
    if (product && product.gameOfferMin) {
      const payable = priceFor(plan, true, config).payablePaise;
      if (payable < cfg0.gameOfferMinPayablePaise) {
        return { ok:false, reason:'below_minimum', payablePaise:payable,
          minPayablePaise:cfg0.gameOfferMinPayablePaise,
          message:'70% OFF needs a minimum purchase of ₹199 after discount. This pack is too small for the offer — please choose a bigger pack.' };
      }
    }
    const rawPrice = priceFor(plan, true, config);
    const subsidy = rawPrice.payablePaise < cfg0.minOrderPayablePaise &&
        plan.pricePaise >= cfg0.minOrderPayablePaise
      ? plan.pricePaise - cfg0.minOrderPayablePaise : rawPrice.discountPaise;
    if (budgetSummary(state, config).remainingPaise < subsidy) {
      return { ok: false, reason: 'budget_exhausted', subsidyPaise: subsidy };
    }
    return { ok: true, reason: 'ok', subsidyPaise: subsidy };
  }

  function draftOrderRaw(state, planId, config, userId) {
    const found = findPlan(planId);
    if (!found) throw new Error('draftOrder: unknown plan ' + planId);
    if (!found.product.buyable) {
      throw new Error('draftOrder: product is not buyable yet: ' + found.product.id);
    }
    // Half Yearly fixed Rs.429 first-purchase price comes before the
    // special offer, so buying it at Rs.429 does not consume the
    // customer's 85% / Yearly Rs.999 deal.
    if (typeof found.plan.fixedFirstPurchasePayablePaise === 'number') {
      const firstOffer = canApplyFirstPurchase(state, found.plan, config, userId, found.product);
      if (firstOffer.ok) {
        return Object.assign({
          planId: found.plan.id, productId: found.product.id,
          productName: found.product.name, planLabel: found.plan.label,
          period: found.plan.period,
          offerReason: 'ok', offerMessage: 'First purchase price ₹429',
          gameOfferMin: Boolean(found.product.gameOfferMin),
        }, priceFor(found.plan, true, config));
      }
    }
    // Special offer (85% apology) overrides first-purchase 70% and the
    // Rs.199 game minimum; budget reserve = its discount amount.
    const special = specialOfferFor(state, userId);
    if (special) {
      // Owner 2026-12-21: this customer's Yearly Premium is fixed Rs.999
      // (direct special price, no promo code needed), overriding the
      // 85% offer for that plan only. Other plans keep 85%.
      if (special.fixedPricePlanId === found.plan.id &&
          typeof special.fixedPayablePaise === 'number') {
        const discountPaise = found.plan.pricePaise - special.fixedPayablePaise;
        if (budgetSummary(state, config).remainingPaise >= discountPaise) {
          return {
            planId: found.plan.id, productId: found.product.id,
            productName: found.product.name, planLabel: found.plan.label,
            period: found.plan.period,
            offerReason: 'special_offer',
            offerMessage: '₹' + (special.fixedPayablePaise / 100) + ' special price for you',
            gameOfferMin: Boolean(found.product.gameOfferMin),
            basePaise: found.plan.pricePaise,
            discountPercent: Math.round((discountPaise / found.plan.pricePaise) * 100),
            discountPaise,
            payablePaise: special.fixedPayablePaise,
            firstPurchaseApplied: false,
            specialOfferApplied: true,
            specialFixedPrice: true,
          };
        }
      }
      let specialPrice = priceFor(found.plan, false, config, special.percent);
      // Nothing goes below Rs.369, even on the 85% special offer
      // (owner 2026-12-20 universal minimum order amount).
      if (found.plan.pricePaise >= CONFIG.minOrderPayablePaise &&
          specialPrice.payablePaise < CONFIG.minOrderPayablePaise) {
        const payablePaise = CONFIG.minOrderPayablePaise;
        const discountPaise = found.plan.pricePaise - payablePaise;
        specialPrice = Object.assign({}, specialPrice, {
          payablePaise, discountPaise,
          discountPercent: Math.round((discountPaise / found.plan.pricePaise) * 100),
          fixedFirstPurchasePrice: true,
        });
      }
      if (budgetSummary(state, config).remainingPaise >= specialPrice.discountPaise) {
        return Object.assign({
          planId: found.plan.id, productId: found.product.id,
          productName: found.product.name, planLabel: found.plan.label,
          period: found.plan.period,
          offerReason: 'special_offer',
          offerMessage: specialPrice.fixedFirstPurchasePrice ? 'Minimum order amount ₹369 applied' : special.percent + '% OFF special offer applied',
          gameOfferMin: Boolean(found.product.gameOfferMin),
        }, specialPrice, { specialOfferApplied: true, firstPurchaseApplied: false });
      }
    }
    const offer = canApplyFirstPurchase(state, found.plan, config, userId, found.product);
    const price = priceFor(found.plan, offer.ok, config);
    return Object.assign(
      {
        planId: found.plan.id,
        productId: found.product.id,
        productName: found.product.name,
        planLabel: found.plan.label,
        period: found.plan.period,
        offerReason: offer.reason, offerMessage: offer.message || '',
        gameOfferMin: Boolean(found.product.gameOfferMin),
      },
      price
    );
  }

  // Universal minimum payable Rs.369 on every order (owner 2026-12-20):
  // a discounted price below Rs.369 clamps up to Rs.369; a pack whose
  // normal price is below Rs.369 is blocked with a clear message instead
  // of silently charging Rs.369 for it. Wallet deposits are not orders
  // and keep their own Rs.149 minimum.
  function draftOrder(state, planId, config, userId, promoCode) {
    if (normalizePromoCode(promoCode)) {
      const check = validatePromoCode(planId, promoCode);
      const base = draftOrderRaw(state, planId, config, userId);
      if (!check.ok) {
        // Invalid / wrong-product code: price unchanged, clear error.
        return Object.assign({}, base, {
          promoApplied: false, promoCode: normalizePromoCode(promoCode),
          promoError: check.message, promoErrorReason: check.reason,
        });
      }
      const discountPaise = base.basePaise - check.promo.payablePaise;
      return Object.assign({}, base, {
        payablePaise: check.promo.payablePaise,
        discountPaise,
        discountPercent: Math.round((discountPaise / base.basePaise) * 100),
        firstPurchaseApplied: false,
        specialOfferApplied: false,
        specialFixedPrice: false,
        fixedFirstPurchasePrice: false,
        belowOrderMinimum: false,
        minimumPayableApplied: false,
        promoApplied: true,
        promoCode: check.promo.code,
        offerReason: 'promo_code',
        offerMessage: check.promo.label,
      });
    }
    const draft = draftOrderRaw(state, planId, config, userId);
    const minPaise = (config && config.minOrderPayablePaise) || MIN_ORDER_PAYABLE_PAISE;
    if (draft.payablePaise >= minPaise) return draft;
    if (draft.basePaise < minPaise) {
      return Object.assign({}, draft, {
        belowOrderMinimum: true,
        minOrderPayablePaise: minPaise,
        offerReason: 'below_order_minimum',
        offerMessage: MIN_ORDER_MESSAGE,
      });
    }
    const discountPaise = draft.basePaise - minPaise;
    return Object.assign({}, draft, {
      payablePaise: minPaise,
      discountPaise,
      discountPercent: Math.round((discountPaise / draft.basePaise) * 100),
      minimumPayableApplied: true,
      minOrderPayablePaise: minPaise,
      offerMessage: draft.offerMessage && draft.offerReason === 'special_offer'
        ? draft.offerMessage : 'Minimum order amount ₹369 applied',
    });
  }

  // Preserve wallets/deposits through every order transition.
  function syncState(orders, prevState) {
    const specialOffers = {};
    for (const [uid, offer] of Object.entries(specialOffersOf(prevState))) {
      specialOffers[uid] = Object.assign({}, offer);
    }
    const apologyGrants = {};
    for (const [uid, grant] of Object.entries(apologyGrantsOf(prevState))) {
      apologyGrants[uid] = Object.assign({}, grant);
    }
    const yearly649Grants = {};
    for (const [uid, grant] of Object.entries(yearly649GrantsOf(prevState))) {
      yearly649Grants[uid] = Object.assign({}, grant);
    }
    const ownerCopyGrants = {};
    for (const [uid, grant] of Object.entries(ownerCopyGrantsOf(prevState))) {
      ownerCopyGrants[uid] = Object.assign({}, grant);
    }
    const broadcasts = JSON.parse(JSON.stringify(broadcastsOf(prevState)));
    const manualCredits = {};
    for (const [cid, credit] of Object.entries(manualCreditsOf(prevState))) {
      manualCredits[cid] = Object.assign({}, credit);
    }
    const voiceGrants = {};
    for (const [gid, grant] of Object.entries(voiceGrantsOf(prevState))) {
      voiceGrants[gid] = Object.assign({}, grant);
    }
    return {
      orders,
      wallets: Object.assign({}, walletsOf(prevState)),
      deposits: depositsOf(prevState).slice(),
      specialOffers,
      apologyGrants,
      yearly649Grants,
      ownerCopyGrants,
      broadcasts,
      manualCredits,
      voiceGrants,
      firstPurchaseUsed: orders.some(
        (o) => o.firstPurchaseApplied && ['paid', 'approved', 'sent_to_team', 'delivered'].includes(o.status)
      ),
    };
  }

  // Auto-expire unpaid checkouts: reserve + eligibility released.
  function expirePendingOrders(state, nowMs, config) {
    const cfg = Object.assign({}, CONFIG, config || {});
    const now = nowMs == null ? Date.now() : nowMs;
    let changed=false;
    const orders=ordersOf(state).map(o=>{
      if(o.status!=='pending_payment') return o;
      const at=Date.parse(o.at||''); if(!Number.isFinite(at)||now-at<cfg.pendingPaymentExpiryMs) return o;
      changed=true;
      return Object.assign({},o,{status:'cancelled',cancelReason:'payment_expired',
        statusHistory:(o.statusHistory||[]).concat({status:'cancelled',at:new Date(now).toISOString()})});
    });
    return {state:changed?syncState(orders,state):state,changed};
  }

  // Auto-expire unpaid wallet deposits after the same 30 minutes as
  // unpaid checkouts, so repeated Add-money taps do not pile up pending
  // rows forever. No money moves: an expired deposit was never credited.
  function expirePendingDeposits(state, nowMs, config) {
    const cfg = Object.assign({}, CONFIG, config || {});
    const now = nowMs == null ? Date.now() : nowMs;
    let changed = false;
    const deposits = depositsOf(state).map((d) => {
      if (d.status !== 'pending') return d;
      const at = Date.parse(d.at || '');
      if (!Number.isFinite(at) || now - at < cfg.pendingPaymentExpiryMs) return d;
      changed = true;
      return Object.assign({}, d, { status: 'expired',
        expiredAt: new Date(now).toISOString() });
    });
    if (!changed) return { state, changed: false };
    const next = syncState(ordersOf(state), state);
    next.deposits = deposits;
    return { state: next, changed: true };
  }

  // Create a real order in pending_payment. Its first-purchase subsidy is
  // reserved from the sponsor budget immediately, so the budget cannot be
  // oversold while payment is pending. Eligibility is only consumed on paid.
  function createOrder(state, planId, customer, meta, config) {
    const c = customer || {};
    const m = meta || {};
    const draft = draftOrder(state, planId, config, c.telegramUserId, c.promoCode);
    if (draft.promoError) {
      const err = new Error(draft.promoError);
      err.code = 'INVALID_PROMO';
      throw err;
    }
    if (draft.belowOrderMinimum) {
      const err = new Error(MIN_ORDER_MESSAGE);
      err.code = 'BELOW_ORDER_MINIMUM';
      throw err;
    }
    const order = Object.assign({}, draft, {
      id: m.id || 'GS-' + Date.now().toString(36).toUpperCase(),
      status: 'pending_payment',
      at: m.at || new Date().toISOString(),
      telegramUserId: c.telegramUserId == null ? null : String(c.telegramUserId),
      customerTelegram: (c.customerTelegram || '').trim(),
      deliveryTarget: (c.deliveryTarget || '').trim(),
      deliveryNote: '',
      paymentMethod: null, // 'wallet' | 'exnpay' once paid
      walletRefunded: false,
      statusHistory: [{ status: 'pending_payment', at: m.at || new Date().toISOString() }],
    });
    return { state: syncState(ordersOf(state).concat(order), state), order };
  }

  // Move an order through its lifecycle. Delivered REQUIRES a delivery note.
  function setOrderStatus(state, orderId, status, opts) {
    const o = opts || {};
    if (!ORDER_STATUSES.includes(status)) throw new Error('setOrderStatus: bad status ' + status);
    const orders = ordersOf(state).slice();
    const idx = orders.findIndex((x) => x.id === orderId);
    if (idx === -1) throw new Error('setOrderStatus: order not found ' + orderId);
    const current = orders[idx];
    if (current.status === status) {
      // Idempotent: double-tap Approve/Reject (or webhook redelivery)
      // returns the order unchanged, no duplicate history entry.
      return { state: syncState(orders, state), order: current };
    }
    if (!TRANSITIONS[current.status].includes(status)) {
      throw new Error('setOrderStatus: ' + current.status + ' -> ' + status + ' not allowed');
    }
    const deliveryNote = (o.deliveryNote || current.deliveryNote || '').trim();
    if (status === 'delivered' && deliveryNote.length < 3) {
      throw new Error('setOrderStatus: delivery note is required before delivered');
    }
    const at = o.at || new Date().toISOString();
    const updated = Object.assign({}, current, {
      status,
      deliveryNote,
      statusHistory: (current.statusHistory || []).concat({ status, at }),
    });
    orders[idx] = updated;
    let next = syncState(orders, state);
    // Special offer: consumed only once paid; rejected/failed/refunded
    // restores it for the next order.
    if (current.specialOfferApplied && current.telegramUserId != null) {
      const uid = String(current.telegramUserId);
      if (next.specialOffers[uid]) {
        next.specialOffers[uid].used =
          ['paid', 'approved', 'sent_to_team', 'delivered'].includes(status);
      }
    }
    // Wallet-paid order rejected/refunded: balance returns automatically,
    // exactly once. EXN-Pay-paid stays manual-refund-pending (no refund API).
    if ((status === 'rejected' || status === 'refunded') &&
        current.paymentMethod === 'wallet' && !current.walletRefunded &&
        current.telegramUserId != null) {
      const wallets = Object.assign({}, next.wallets);
      const uid = String(current.telegramUserId);
      wallets[uid] = (wallets[uid] || 0) + (current.payablePaise || 0);
      updated.walletRefunded = true;
      orders[idx] = updated;
      next = Object.assign({}, next, { orders, wallets });
    }
    return { state: next, order: updated };
  }

  // Back-compat helper: record a finished outcome in one step.
  // success -> paid (offer consumed); failed/cancelled -> eligibility kept.
  function applyOrderOutcome(state, draft, outcome, meta) {
    if (!['success', 'failed', 'cancelled'].includes(outcome)) {
      throw new Error('applyOrderOutcome: bad outcome ' + outcome);
    }
    const m = meta || {};
    const at = m.at || new Date().toISOString();
    const order = Object.assign({}, draft, {
      id: m.id || 'GS-' + Date.now().toString(36).toUpperCase(),
      status: outcome === 'success' ? 'paid' : outcome,
      at,
      customerTelegram: draft.customerTelegram || '',
      deliveryTarget: draft.deliveryTarget || '',
      deliveryNote: '',
      statusHistory: [{ status: outcome === 'success' ? 'paid' : outcome, at }],
    });
    const next = syncState(ordersOf(state).concat(order), state);
    if (order.specialOfferApplied && order.telegramUserId != null &&
        next.specialOffers[String(order.telegramUserId)]) {
      next.specialOffers[String(order.telegramUserId)].used = outcome === 'success';
    }
    return { state: next, order };
  }

  // One-time apology grant (owner 2026-12-20, Monthly plan removal):
  // +Rs.20 wallet credit and an 85% OFF special offer for the next order.
  // Idempotent via state.apologyGrants[userId] — repeat calls never
  // credit twice. Message sending is the server's job (messageSent flag).
  function applyApologyGrant(state, userId, meta) {
    const uid = String(userId);
    const m = meta || {};
    if (apologyGrantsOf(state)[uid]) {
      return { state: syncState(ordersOf(state), state), changed: false,
        balancePaise: walletBalancePaise(state, uid),
        grant: apologyGrantsOf(state)[uid] };
    }
    const next = syncState(ordersOf(state), state);
    next.wallets[uid] = (next.wallets[uid] || 0) + 2000;
    next.specialOffers[uid] = { percent: 85, reason: 'apology-monthly-plan',
      used: false, grantedAt: m.at || new Date().toISOString() };
    next.apologyGrants[uid] = { at: m.at || new Date().toISOString(),
      creditPaise: 2000, messageSent: false };
    return { state: next, changed: true, balancePaise: next.wallets[uid],
      grant: next.apologyGrants[uid] };
  }
  function markApologyMessageSent(state, userId) {
    const uid = String(userId);
    const next = syncState(ordersOf(state), state);
    if (next.apologyGrants[uid]) next.apologyGrants[uid].messageSent = true;
    return next;
  }

  // Owner manual wallet credit (owner order 2026-12-20): adds a fixed
  // amount to one user's wallet with a clear reason entry. Idempotent
  // via state.manualCredits[creditId] — repeat calls never credit twice.
  function applyManualCredit(state, credit) {
    const c = credit || {};
    const creditId = String(c.creditId || '');
    const uid = String(c.userId || '');
    const amountPaise = c.amountPaise;
    if (!creditId || !uid || !Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw new Error('Manual credit needs creditId, userId and a positive integer amountPaise');
    }
    const existing = manualCreditsOf(state)[creditId];
    if (existing) {
      return { state: syncState(ordersOf(state), state), changed: false,
        balanceBeforePaise: existing.balanceBeforePaise,
        balanceAfterPaise: walletBalancePaise(state, uid),
        credit: existing };
    }
    const balanceBeforePaise = walletBalancePaise(state, uid);
    const next = syncState(ordersOf(state), state);
    next.wallets[uid] = (next.wallets[uid] || 0) + amountPaise;
    next.manualCredits[creditId] = {
      at: c.at || new Date().toISOString(),
      telegramUserId: uid,
      creditPaise: amountPaise,
      reason: String(c.reason || 'owner-manual-credit'),
      balanceBeforePaise,
      balanceAfterPaise: next.wallets[uid],
    };
    return { state: next, changed: true, balanceBeforePaise,
      balanceAfterPaise: next.wallets[uid],
      credit: next.manualCredits[creditId] };
  }

  // One-time Yearly fixed-price deal for the same customer (Rs.649 on
  // 2026-12-20, raised to Rs.999 by owner 2026-12-21): merges a
  // fixed-price Yearly override into his special offer. Other
  // products keep the 85% offer; buying Yearly at Rs.999 consumes it.
  // Idempotent via state.yearly649Grants[userId].
  function applyYearly649Grant(state, userId, meta) {
    const uid = String(userId);
    const m = meta || {};
    if (yearly649GrantsOf(state)[uid]) {
      return { state: syncState(ordersOf(state), state), changed: false,
        grant: yearly649GrantsOf(state)[uid] };
    }
    const next = syncState(ordersOf(state), state);
    const existing = next.specialOffers[uid] || {};
    next.specialOffers[uid] = Object.assign({}, existing, {
      percent: existing.percent || 85,
      reason: 'yearly-999-special',
      used: false,
      fixedPricePlanId: 'premium-annual',
      fixedPayablePaise: 99900,
      grantedAt: existing.grantedAt || m.at || new Date().toISOString(),
    });
    next.yearly649Grants[uid] = { at: m.at || new Date().toISOString(),
      payablePaise: 99900, messageSent: false };
    return { state: next, changed: true, grant: next.yearly649Grants[uid] };
  }
  function markYearly649MessageSent(state, userId) {
    const uid = String(userId);
    const next = syncState(ordersOf(state), state);
    if (next.yearly649Grants[uid]) next.yearly649Grants[uid].messageSent = true;
    return next;
  }

  // One-time copy of the two customer bot messages to the owner
  // (owner request 2026-12-20). Messages only: no wallet credit and
  // no special offer. Idempotent per message via ownerCopyGrants.
  function applyOwnerCopyGrant(state, userId, meta) {
    const uid = String(userId);
    const m = meta || {};
    if (ownerCopyGrantsOf(state)[uid]) {
      return { state: syncState(ordersOf(state), state), changed: false,
        grant: ownerCopyGrantsOf(state)[uid] };
    }
    const next = syncState(ordersOf(state), state);
    next.ownerCopyGrants[uid] = { at: m.at || new Date().toISOString(),
      message1Sent: false, message2Sent: false };
    return { state: next, changed: true, grant: next.ownerCopyGrants[uid] };
  }
  function markOwnerCopyMessageSent(state, userId, which) {
    const uid = String(userId);
    const next = syncState(ordersOf(state), state);
    if (next.ownerCopyGrants[uid]) {
      if (which === 1) next.ownerCopyGrants[uid].message1Sent = true;
      if (which === 2) next.ownerCopyGrants[uid].message2Sent = true;
    }
    return next;
  }

  // One-time broadcast to every known customer (owner 2026-12-20:
  // server-problem price correction). Recipients are collected from
  // orders, wallets, deposits and special offers; admins and
  // non-numeric/demo ids are excluded. Idempotent via
  // state.broadcasts[broadcastId]: the recipient list is frozen on
  // first call and each recipient is marked sent/failed exactly once,
  // so a repeat trigger call never resends.
  function collectBroadcastRecipients(state, adminIds) {
    const admins = new Set((adminIds || []).map(String));
    const found = new Set();
    const add = (uid) => {
      if (uid == null) return;
      const id = String(uid).trim();
      if (!/^\d+$/.test(id) || admins.has(id)) return;
      found.add(id);
    };
    for (const o of ordersOf(state)) add(o.telegramUserId);
    for (const uid of Object.keys(walletsOf(state))) add(uid);
    for (const d of depositsOf(state)) add(d.telegramUserId);
    for (const uid of Object.keys(specialOffersOf(state))) add(uid);
    return Array.from(found).sort();
  }
  function applyBroadcastGrant(state, broadcastId, recipients, meta) {
    const id = String(broadcastId);
    const m = meta || {};
    if (broadcastsOf(state)[id]) {
      return { state: syncState(ordersOf(state), state), changed: false,
        broadcast: broadcastsOf(state)[id] };
    }
    const next = syncState(ordersOf(state), state);
    const frozen = {};
    for (const uid of recipients || []) {
      frozen[String(uid)] = { sent: false, failed: false };
    }
    next.broadcasts[id] = { at: m.at || new Date().toISOString(),
      recipients: frozen, completed: false };
    return { state: next, changed: true, broadcast: next.broadcasts[id] };
  }
  function markBroadcastRecipient(state, broadcastId, userId, ok) {
    const next = syncState(ordersOf(state), state);
    const b = next.broadcasts[String(broadcastId)];
    if (b && b.recipients[String(userId)]) {
      b.recipients[String(userId)] = ok
        ? { sent: true, failed: false } : { sent: false, failed: true };
      b.completed = Object.values(b.recipients)
        .every((r) => r.sent || r.failed);
    }
    return next;
  }
  function broadcastSummary(state, broadcastId) {
    const b = broadcastsOf(state)[String(broadcastId)];
    if (!b) return { total: 0, sent: 0, failed: 0, pending: 0, completed: false };
    const rows = Object.values(b.recipients || {});
    const sent = rows.filter((r) => r.sent).length;
    const failed = rows.filter((r) => r.failed).length;
    return { total: rows.length, sent, failed,
      pending: rows.length - sent - failed,
      completed: Boolean(b.completed) };
  }

  // One-time Hindi voice apology (owner 2026-12-21) to one customer.
  // Idempotent via state.voiceGrants[grantId]; sending is server's job.
  function applyVoiceGrant(state, grantId, userId, meta) {
    const gid = String(grantId);
    const m = meta || {};
    if (voiceGrantsOf(state)[gid]) {
      return { state: syncState(ordersOf(state), state), changed: false,
        grant: voiceGrantsOf(state)[gid] };
    }
    const next = syncState(ordersOf(state), state);
    next.voiceGrants[gid] = { at: m.at || new Date().toISOString(),
      telegramUserId: String(userId), voiceSent: false };
    return { state: next, changed: true, grant: next.voiceGrants[gid] };
  }
  function markVoiceSent(state, grantId) {
    const next = syncState(ordersOf(state), state);
    if (next.voiceGrants[String(grantId)]) {
      next.voiceGrants[String(grantId)].voiceSent = true;
    }
    return next;
  }

  // ---- Wallet ------------------------------------------------------------
  // Optional deposit (min Rs.149) via EXN Pay; direct pay stays available.
  function createDeposit(state, userId, amountPaise, meta) {
    const check = validateWalletDeposit(amountPaise);
    if (!check.ok) throw new Error(check.message);
    const m = meta || {};
    // Reuse an existing pending deposit of the same amount for this user
    // instead of stacking duplicates when payment-page creation fails and
    // the customer taps Add money again. Stale pendings expire first.
    const nowMs = m.at ? Date.parse(m.at) : Date.now();
    const swept = expirePendingDeposits(state, Number.isFinite(nowMs) ? nowMs : Date.now());
    const existing = depositsOf(swept.state).find((d) =>
      d.status === 'pending' && d.amountPaise === amountPaise &&
      String(d.telegramUserId) === String(userId));
    if (existing) return { state: swept.state, deposit: existing, reused: true };
    const deposit = {
      id: m.id || 'WALLET-' + Date.now().toString(36).toUpperCase(),
      telegramUserId: String(userId),
      amountPaise,
      status: 'pending',
      at: m.at || new Date().toISOString(),
      creditedAt: null,
      payment: null,
      utr: '',
    };
    const next = syncState(ordersOf(swept.state), swept.state);
    next.deposits = depositsOf(swept.state).concat(deposit);
    return { state: next, deposit, reused: false };
  }

  // EXN Pay verdict for a deposit. SUCCESS credits exactly once (webhook
  // redelivery / status poll after credit are no-ops); FAILURE never credits.
  function applyDepositVerdict(state, depositId, txnStatus, utr, at) {
    const deposits = depositsOf(state).slice();
    const idx = deposits.findIndex((d) => d.id === depositId);
    if (idx === -1) throw new Error('applyDepositVerdict: deposit not found ' + depositId);
    const current = deposits[idx];
    if (current.status !== 'pending' && current.status !== 'expired') {
      return { state: syncState(ordersOf(state), state), deposit: current, changed: false };
    }
    // A late SUCCESS on an expired deposit still credits (the customer did
    // pay); a FAILURE on an expired deposit leaves it expired.
    const target = txnStatus === 'SUCCESS' ? 'credited'
      : txnStatus === 'FAILURE' && current.status === 'pending' ? 'failed' : null;
    if (!target) return { state: syncState(ordersOf(state), state), deposit: current, changed: false };
    const updated = Object.assign({}, current, {
      status: target,
      utr: utr || current.utr || '',
      creditedAt: target === 'credited' ? (at || new Date().toISOString()) : null,
    });
    deposits[idx] = updated;
    const next = syncState(ordersOf(state), state);
    next.deposits = deposits;
    if (target === 'credited') {
      const wallets = Object.assign({}, next.wallets);
      wallets[updated.telegramUserId] =
        (wallets[updated.telegramUserId] || 0) + updated.amountPaise;
      next.wallets = wallets;
    }
    return { state: next, deposit: updated, changed: true };
  }

  // Pay a pending order from wallet balance. Deducts + marks paid; the
  // order then follows the same admin Approve/Reject flow as EXN Pay.
  function payOrderWithWallet(state, orderId, userId) {
    const orders = ordersOf(state).slice();
    const idx = orders.findIndex((x) => x.id === orderId);
    if (idx === -1) throw new Error('payOrderWithWallet: order not found ' + orderId);
    const current = orders[idx];
    if (userId != null && String(current.telegramUserId) !== String(userId)) {
      throw new Error('payOrderWithWallet: order not found ' + orderId);
    }
    if (current.status !== 'pending_payment') {
      throw new Error('This order is not waiting for payment.');
    }
    const uid = String(current.telegramUserId);
    const balance = walletBalancePaise(state, uid);
    if (balance < current.payablePaise) {
      const err = new Error('Insufficient wallet balance. You need ' +
        formatINR(current.payablePaise - balance) + ' more, or pay directly with EXN Pay.');
      err.code = 'INSUFFICIENT_WALLET';
      err.balancePaise = balance;
      err.shortfallPaise = current.payablePaise - balance;
      throw err;
    }
    const paid = setOrderStatus(state, orderId, 'paid');
    const nextOrders = paid.state.orders.map((x) => (x.id === orderId
      ? Object.assign({}, x, {
          paymentMethod: 'wallet',
          payment: { provider: 'wallet', txnStatus: 'SUCCESS' },
        })
      : x));
    const wallets = Object.assign({}, paid.state.wallets);
    wallets[uid] = balance - current.payablePaise;
    const next = Object.assign({}, paid.state, { orders: nextOrders, wallets });
    return { state: next, order: nextOrders.find((x) => x.id === orderId), balancePaise: wallets[uid] };
  }

  // Clean one-tap forward text for the owner's team.
  function formatOrderForTeam(order) {
    const lines = [
      'New Order — ANOTE OFFICIAL',
      'Order ID: ' + order.id,
      'Product: ' + order.productName + ' (' + order.planLabel + ')',
      'Amount to collect / paid: ' + formatINR(order.payablePaise),
      'Price: ' + formatINR(order.basePaise) +
        (order.discountPaise > 0
          ? ' | Discount: ' + order.discountPercent + '% (-' + formatINR(order.discountPaise) + ')' +
            (order.promoApplied ? ' [Promo code ' + order.promoCode + ']' : order.specialOfferApplied ? ' [Special offer]' : order.firstPurchaseApplied ? ' [First purchase]' : '')
          : ' | Discount: none'),
      'Status: ' + statusLabel(order.status),
      'Customer Telegram: ' + (order.customerTelegram || '-'),
      'Delivery target: ' + (order.deliveryTarget || '-'),
    ];
    if (order.deliveryNote) lines.push('Delivery note: ' + order.deliveryNote);
    return lines.join('\n');
  }

  function formatINR(paise) {
    return '₹' + (paise / 100).toLocaleString('en-IN', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
  }

  return {
    CONFIG, MIN_WALLET_DEPOSIT_PAISE, MIN_ORDER_PAYABLE_PAISE,
    MIN_ORDER_MESSAGE, PAYMENT_CONFIG, CATALOG,
    ORDER_STATUSES, STATUS_LABEL, statusLabel,
    paymentSetup, findPlan, priceFor, createState,
    PROMO_CODES, normalizePromoCode, validatePromoCode,
    isFirstPurchaseEligible, budgetSummary, canApplyFirstPurchase,
    draftOrder, createOrder, expirePendingOrders, expirePendingDeposits,
    setOrderStatus, applyOrderOutcome,
    specialOfferFor, applyApologyGrant, markApologyMessageSent, applyManualCredit,
    applyYearly649Grant, markYearly649MessageSent,
    applyOwnerCopyGrant, markOwnerCopyMessageSent,
    collectBroadcastRecipients, applyBroadcastGrant,
    markBroadcastRecipient, broadcastSummary,
    applyVoiceGrant, markVoiceSent,
    walletBalancePaise, validateWalletDeposit, createDeposit,
    applyDepositVerdict, payOrderWithWallet,
    formatOrderForTeam, formatINR,
  };
});
