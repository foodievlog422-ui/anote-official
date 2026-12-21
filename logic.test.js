// Run: node --test logic.test.js   (or: npm test)
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('./logic.js');

const annual = L.findPlan('premium-annual').plan;
const halfYearly = L.findPlan('premium-half-yearly').plan;

test('Premium plans: Half Yearly Rs.1,199.50 (half of Yearly), Yearly Rs.2,399, no Monthly', () => {
  assert.equal(halfYearly.pricePaise, 119950);
  assert.equal(annual.pricePaise, 239900);
  assert.equal(halfYearly.pricePaise * 2, annual.pricePaise);
  assert.equal(L.findPlan('premium-monthly'), null);
  assert.throws(() => L.draftOrder(L.createState(), 'premium-monthly'), /unknown plan/);
  const premium = L.CATALOG.find((p) => p.id === 'tg-premium');
  assert.deepEqual(premium.plans.map((p) => p.label), ['Half Yearly', 'Yearly']);
});

test('Half Yearly first purchase fixed Rs.429 for everyone, saving 770.50', () => {
  const p = L.priceFor(halfYearly, true);
  assert.equal(p.payablePaise, 42900);
  assert.equal(p.fixedFirstPurchasePrice, true);
  assert.equal(p.discountPaise, 77050);
  assert.equal(L.formatINR(p.payablePaise), '₹429.00');
  assert.equal(L.formatINR(p.discountPaise), '₹770.50');
  assert.equal(p.firstPurchaseApplied, true);
});

test('first purchase 70% OFF: Yearly 2399 -> 719.70/year, saving 1,679.30', () => {
  const p = L.priceFor(annual, true);
  assert.equal(p.payablePaise, 71970);
  assert.equal(p.discountPaise, 167930);
  assert.equal(L.formatINR(p.payablePaise), '₹719.70');
  assert.equal(L.formatINR(p.discountPaise), '₹1,679.30');
  // per-month equivalent shown in UI
  assert.equal(Math.round(p.payablePaise / 12), 5998); // ₹59.98/month
});

test('second order gets NO 70% (normal discount default 0 = full price)', () => {
  let state = L.createState();
  const first = L.draftOrder(state, 'premium-half-yearly');
  assert.equal(first.payablePaise, 42900);
  state = L.applyOrderOutcome(state, first, 'success').state;
  assert.equal(state.firstPurchaseUsed, true);
  assert.equal(L.isFirstPurchaseEligible(state), false);

  const second = L.draftOrder(state, 'premium-half-yearly');
  assert.equal(second.discountPercent, 0);
  assert.equal(second.payablePaise, 119950);
  assert.equal(second.firstPurchaseApplied, false);
});

test('failed payment keeps first-purchase eligibility', () => {
  let state = L.createState();
  const draft = L.draftOrder(state, 'premium-annual');
  assert.equal(draft.payablePaise, 71970);
  state = L.applyOrderOutcome(state, draft, 'failed').state;
  assert.equal(state.firstPurchaseUsed, false);
  assert.equal(L.isFirstPurchaseEligible(state), true);
  // retry still gets 70%
  assert.equal(L.draftOrder(state, 'premium-annual').payablePaise, 71970);
});

test('cancelled payment keeps first-purchase eligibility', () => {
  let state = L.createState();
  state = L.applyOrderOutcome(state, L.draftOrder(state, 'premium-half-yearly'), 'cancelled').state;
  assert.equal(L.isFirstPurchaseEligible(state), true);
  assert.equal(L.draftOrder(state, 'premium-half-yearly').payablePaise, 42900);
});

test('orders are recorded with status; input state is not mutated', () => {
  const state = L.createState();
  const { state: next, order } = L.applyOrderOutcome(
    state,
    L.draftOrder(state, 'premium-half-yearly'),
    'success',
    { id: 'TEST-1', at: '2026-12-19T00:00:00.000Z' }
  );
  assert.equal(state.orders.length, 0);
  assert.equal(next.orders.length, 1);
  assert.equal(order.status, 'paid');
  assert.equal(order.payablePaise, 42900);
});

test('normal discount is a config value (when owner decides, e.g. 10%)', () => {
  const p = L.priceFor(halfYearly, false, { normalDiscountPercent: 10 });
  assert.equal(p.discountPercent, 10);
  assert.equal(p.payablePaise, 107955); // ₹1,079.55
});

test('Amazon/Flipkart Rs.1,000 voucher: Rs.369 first purchase (minimum), Rs.1,000 repeat', () => {
  for (const planId of ['amazon-1000', 'flipkart-1000']) {
    const first = L.draftOrder(L.createState(), planId, null, 'u1');
    assert.equal(first.basePaise, 100000, planId);
    assert.equal(first.discountPaise, 63100, planId);
    assert.equal(first.payablePaise, 36900, planId);
    assert.equal(first.firstPurchaseApplied, true, planId);
    // Repeat: first purchase already consumed by a paid order.
    const used = { orders: [{ id: 'X', telegramUserId: 'u1', firstPurchaseApplied: true, status: 'delivered', discountPaise: 70000 }] };
    const repeat = L.draftOrder(used, planId, null, 'u1');
    assert.equal(repeat.payablePaise, 100000, planId);
    assert.equal(repeat.discountPaise, 0, planId);
  }
  assert.throws(() => L.draftOrder(L.createState(), 'no-such-plan'));
});

// ---- Owner update 2026-12-19: real-order-ready + Rs.35,000 budget ----

test('budget: 20 Yearly subsidies = Rs.33,586; 21st Annual gets NO 70%', () => {
  // 20 delivered Yearly first-purchase orders against the Rs.35,000 budget.
  const orders = Array.from({ length: 20 }, (_, i) => ({
    id: 'GS-B' + i, planId: 'premium-annual', productName: 'Telegram Premium',
    planLabel: 'Yearly', basePaise: 239900, discountPercent: 70,
    discountPaise: 167930, payablePaise: 71970, firstPurchaseApplied: true,
    status: 'delivered', customerTelegram: '@u' + i, deliveryTarget: '@u' + i, deliveryNote: 'done',
  }));
  const budget = L.budgetSummary({ orders });
  assert.equal(budget.budgetPaise, 3500000);
  assert.equal(budget.heldPaise, 3358600); // Rs.33,586.00
  assert.equal(budget.remainingPaise, 141400); // Rs.1,414.00 < Rs.1,679.30 subsidy
  // 21st Yearly for a fresh user with only the remaining budget available:
  const cfg = { sponsorBudgetPaise: budget.remainingPaise };
  const draft21 = L.draftOrder(L.createState(), 'premium-annual', cfg);
  assert.equal(draft21.firstPurchaseApplied, false);
  assert.equal(draft21.offerReason, 'budget_exhausted');
  assert.equal(draft21.payablePaise, 239900); // full price, no 70%
  // ...while a Half Yearly subsidy (Rs.830.50) still fits the remainder.
  assert.equal(L.draftOrder(L.createState(), 'premium-half-yearly', cfg).payablePaise, 42900);
});

test('budget auto-stop in draftOrder when remaining cannot cover subsidy', () => {
  // Small budget via config: Rs.1,000 covers Half Yearly subsidy, not Yearly.
  const cfg = { sponsorBudgetPaise: 100000 };
  const annualDraft = L.draftOrder(L.createState(), 'premium-annual', cfg);
  assert.equal(annualDraft.firstPurchaseApplied, false);
  assert.equal(annualDraft.offerReason, 'budget_exhausted');
  assert.equal(annualDraft.payablePaise, 239900);
  const halfYearlyDraft = L.draftOrder(L.createState(), 'premium-half-yearly', cfg);
  assert.equal(halfYearlyDraft.firstPurchaseApplied, true);
  assert.equal(halfYearlyDraft.payablePaise, 42900);
});

test('pending order reserves budget; failed payment releases it + eligibility', () => {
  let state = L.createState();
  const made = L.createOrder(state, 'premium-annual',
    { customerTelegram: '@buyer', deliveryTarget: '@buyer' }, { id: 'GS-P1' });
  state = made.state;
  assert.equal(made.order.status, 'pending_payment');
  assert.equal(L.budgetSummary(state).heldPaise, 167930);
  assert.equal(state.firstPurchaseUsed, false); // not consumed until paid
  state = L.setOrderStatus(state, 'GS-P1', 'failed').state;
  assert.equal(L.budgetSummary(state).heldPaise, 0);
  assert.equal(L.isFirstPurchaseEligible(state), true);
  assert.equal(L.draftOrder(state, 'premium-annual').payablePaise, 71970);
});

test('order lifecycle: pending -> paid -> approved -> delivered (note required)', () => {
  let { state, order } = L.createOrder(L.createState(), 'premium-half-yearly',
    { customerTelegram: '@buyer', deliveryTarget: '@buyer' }, { id: 'GS-L1' });
  assert.throws(() => L.setOrderStatus(state, 'GS-L1', 'delivered', { deliveryNote: 'x y z' }));
  assert.throws(() => L.setOrderStatus(state, 'GS-L1', 'approved'), /not allowed/);
  assert.throws(() => L.setOrderStatus(state, 'GS-L1', 'rejected'), /not allowed/);
  state = L.setOrderStatus(state, 'GS-L1', 'paid').state;
  assert.equal(state.firstPurchaseUsed, true);
  state = L.setOrderStatus(state, 'GS-L1', 'approved').state;
  assert.equal(L.statusLabel('approved'), 'Approved — delivery within 7 days');
  // Idempotent double-approve: no duplicate history, no throw.
  const again = L.setOrderStatus(state, 'GS-L1', 'approved');
  assert.equal(again.order.statusHistory.length, 3);
  state = again.state;
  assert.throws(() => L.setOrderStatus(state, 'GS-L1', 'rejected'), /not allowed/);
  assert.throws(() => L.setOrderStatus(state, 'GS-L1', 'delivered', {}), /delivery note/);
  const done = L.setOrderStatus(state, 'GS-L1', 'delivered', { deliveryNote: 'Premium gifted to @buyer' });
  assert.equal(done.order.status, 'delivered');
  assert.equal(done.order.deliveryNote, 'Premium gifted to @buyer');
  assert.equal(done.order.statusHistory.length, 4);
});

test('refunded order releases budget subsidy', () => {
  let { state } = L.createOrder(L.createState(), 'premium-half-yearly', {}, { id: 'GS-R1' });
  state = L.setOrderStatus(state, 'GS-R1', 'paid').state;
  assert.equal(L.budgetSummary(state).heldPaise, 77050);
  state = L.setOrderStatus(state, 'GS-R1', 'refunded').state;
  assert.equal(L.budgetSummary(state).heldPaise, 0);
  assert.equal(L.isFirstPurchaseEligible(state), true);
});

test('team forward text contains id, product, amount, discount, customer, target', () => {
  const { order } = L.createOrder(L.createState(), 'premium-annual',
    { customerTelegram: '@buyer', deliveryTarget: '@giftuser' }, { id: 'GS-T1' });
  const text = L.formatOrderForTeam(order);
  for (const needle of ['GS-T1', 'Telegram Premium (Yearly)', '₹719.70', '70%', '₹1,679.30', '@buyer', '@giftuser']) {
    assert.ok(text.includes(needle), 'missing: ' + needle);
  }
});

test('payment setup: OFF until EXN Pay API key env, key never exposed', () => {
  const setup = L.paymentSetup();
  assert.equal(setup.ready, false);
  assert.equal(setup.provider, null);
  const ready = L.paymentSetup({ apiKey: 'ep_live_test' });
  assert.equal(ready.ready, true);
  assert.equal(ready.provider, 'exnpay');
  assert.ok(!JSON.stringify(ready).includes('ep_live_test'), 'key must not leak to client');
});

test('rejected paid order releases budget + first-purchase eligibility', () => {
  let { state } = L.createOrder(L.createState(), 'premium-half-yearly',
    { customerTelegram: '@buyer', deliveryTarget: '@buyer' }, { id: 'GS-RJ1' });
  state = L.setOrderStatus(state, 'GS-RJ1', 'paid').state;
  assert.equal(L.budgetSummary(state).heldPaise, 77050);
  assert.equal(L.isFirstPurchaseEligible(state), false);
  state = L.setOrderStatus(state, 'GS-RJ1', 'rejected').state;
  assert.equal(L.statusLabel('rejected'), 'Rejected');
  assert.equal(L.budgetSummary(state).heldPaise, 0);
  assert.equal(L.isFirstPurchaseEligible(state), true);
  assert.equal(state.firstPurchaseUsed, false);
  assert.equal(L.draftOrder(state, 'premium-half-yearly').payablePaise, 42900);
  // Idempotent reject; cannot approve a rejected order; refund can follow.
  assert.equal(L.setOrderStatus(state, 'GS-RJ1', 'rejected').order.status, 'rejected');
  assert.throws(() => L.setOrderStatus(state, 'GS-RJ1', 'approved'), /not allowed/);
  assert.equal(L.setOrderStatus(state, 'GS-RJ1', 'refunded').order.status, 'refunded');
});

test('approved order keeps budget + eligibility consumed', () => {
  let { state } = L.createOrder(L.createState(), 'premium-half-yearly', {}, { id: 'GS-AP1' });
  state = L.setOrderStatus(state, 'GS-AP1', 'paid').state;
  state = L.setOrderStatus(state, 'GS-AP1', 'approved').state;
  assert.equal(L.budgetSummary(state).heldPaise, 77050);
  assert.equal(L.isFirstPurchaseEligible(state), false);
  assert.equal(state.firstPurchaseUsed, true);
});

test('wallet deposit: minimum Rs.149 enforced, Rs.149 accepted', () => {
  assert.equal(L.MIN_WALLET_DEPOSIT_PAISE, 14900);
  assert.equal(L.validateWalletDeposit(14899).ok, false);
  assert.equal(L.validateWalletDeposit(14899).message, 'Minimum wallet deposit is ₹149');
  assert.equal(L.validateWalletDeposit(14900).ok, true);
  assert.throws(
    () => L.createDeposit(L.createState(), '111', 10000, { id: 'WALLET-LOW' }),
    /Minimum wallet deposit is ₹149/);
  const made = L.createDeposit(L.createState(), '111', 14900, { id: 'WALLET-OK' });
  assert.equal(made.deposit.status, 'pending');
  assert.equal(L.walletBalancePaise(made.state, '111'), 0, 'no credit before payment');
});

test('wallet deposit credit: SUCCESS credits exactly once, FAILURE never', () => {
  let { state } = L.createDeposit(L.createState(), '111', 29900, { id: 'WALLET-1' });
  let r = L.applyDepositVerdict(state, 'WALLET-1', 'PENDING', '');
  assert.equal(r.changed, false);
  assert.equal(L.walletBalancePaise(r.state, '111'), 0);
  r = L.applyDepositVerdict(r.state, 'WALLET-1', 'SUCCESS', 'UTR1');
  assert.equal(r.deposit.status, 'credited');
  assert.equal(L.walletBalancePaise(r.state, '111'), 29900);
  // Webhook redelivery + poll after credit: no double credit.
  r = L.applyDepositVerdict(r.state, 'WALLET-1', 'SUCCESS', 'UTR1');
  assert.equal(r.changed, false);
  assert.equal(L.walletBalancePaise(r.state, '111'), 29900);

  let failed = L.createDeposit(L.createState(), '222', 14900, { id: 'WALLET-2' });
  failed = L.applyDepositVerdict(failed.state, 'WALLET-2', 'FAILURE', '');
  assert.equal(failed.deposit.status, 'failed');
  assert.equal(L.walletBalancePaise(failed.state, '222'), 0);
});

test('wallet deposit dedupe: same user+amount pending reused, no duplicates', () => {
  const first = L.createDeposit(L.createState(), '111', 14900,
    { id: 'WALLET-D1', at: '2026-12-20T09:30:00Z' });
  assert.equal(first.reused, false);
  const again = L.createDeposit(first.state, '111', 14900,
    { id: 'WALLET-D2', at: '2026-12-20T09:31:00Z' });
  assert.equal(again.reused, true);
  assert.equal(again.deposit.id, 'WALLET-D1');
  assert.equal(again.state.deposits.length, 1);
  // Different amount or different user still creates a new deposit.
  const otherAmt = L.createDeposit(again.state, '111', 50000,
    { id: 'WALLET-D3', at: '2026-12-20T09:32:00Z' });
  assert.equal(otherAmt.reused, false);
  const otherUser = L.createDeposit(otherAmt.state, '222', 14900,
    { id: 'WALLET-D4', at: '2026-12-20T09:32:00Z' });
  assert.equal(otherUser.reused, false);
  assert.equal(otherUser.state.deposits.length, 3);
});

test('wallet deposit expiry: pending 30m+ expires; late SUCCESS still credits', () => {
  const made = L.createDeposit(L.createState(), '111', 14900,
    { id: 'WALLET-E1', at: '2026-12-20T09:30:00Z' });
  const fresh = L.expirePendingDeposits(made.state, Date.parse('2026-12-20T09:59:00Z'));
  assert.equal(fresh.changed, false);
  const exp = L.expirePendingDeposits(made.state, Date.parse('2026-12-20T10:01:00Z'));
  assert.equal(exp.changed, true);
  assert.equal(exp.state.deposits[0].status, 'expired');
  assert.equal(L.walletBalancePaise(exp.state, '111'), 0);
  // After expiry a fresh same-amount deposit is created, not reused.
  const recreated = L.createDeposit(exp.state, '111', 14900,
    { id: 'WALLET-E2', at: '2026-12-20T10:02:00Z' });
  assert.equal(recreated.reused, false);
  assert.equal(recreated.state.deposits.length, 2);
  // Customer actually paid the old page late: SUCCESS still credits once.
  const late = L.applyDepositVerdict(recreated.state, 'WALLET-E1', 'SUCCESS', 'UTRLATE');
  assert.equal(late.deposit.status, 'credited');
  assert.equal(L.walletBalancePaise(late.state, '111'), 14900);
  const lateAgain = L.applyDepositVerdict(late.state, 'WALLET-E1', 'SUCCESS', 'UTRLATE');
  assert.equal(lateAgain.changed, false);
  assert.equal(L.walletBalancePaise(lateAgain.state, '111'), 14900);
});

test('wallet pay: deducts balance, order paid; insufficient rejected', () => {
  let { state } = L.createDeposit(L.createState(), '111', 49900, { id: 'WALLET-3' });
  state = L.applyDepositVerdict(state, 'WALLET-3', 'SUCCESS', 'UTR3').state;
  const made = L.createOrder(state, 'premium-half-yearly',
    { telegramUserId: '111', deliveryTarget: '@buyer' }, { id: 'GS-W1' });
  const paid = L.payOrderWithWallet(made.state, 'GS-W1', '111');
  assert.equal(paid.order.status, 'paid');
  assert.equal(paid.order.paymentMethod, 'wallet');
  assert.equal(paid.balancePaise, 49900 - 42900);
  assert.equal(L.walletBalancePaise(paid.state, '111'), 7000);
  // Wallet survives later order transitions.
  const approved = L.setOrderStatus(paid.state, 'GS-W1', 'approved');
  assert.equal(L.walletBalancePaise(approved.state, '111'), 7000);

  const poor = L.createOrder(L.createState(), 'premium-annual',
    { telegramUserId: '333', deliveryTarget: '@buyer' }, { id: 'GS-W2' });
  assert.throws(() => L.payOrderWithWallet(poor.state, 'GS-W2', '333'),
    (e) => e.code === 'INSUFFICIENT_WALLET' && e.shortfallPaise === 71970);
});

test('rejecting wallet-paid order refunds balance automatically once', () => {
  let { state } = L.createDeposit(L.createState(), '111', 49900, { id: 'WALLET-4' });
  state = L.applyDepositVerdict(state, 'WALLET-4', 'SUCCESS', 'UTR4').state;
  const made = L.createOrder(state, 'premium-half-yearly',
    { telegramUserId: '111', deliveryTarget: '@buyer' }, { id: 'GS-W3' });
  state = L.payOrderWithWallet(made.state, 'GS-W3', '111').state;
  assert.equal(L.walletBalancePaise(state, '111'), 7000);
  const rejected = L.setOrderStatus(state, 'GS-W3', 'rejected');
  assert.equal(rejected.order.walletRefunded, true);
  assert.equal(L.walletBalancePaise(rejected.state, '111'), 49900);
  // Idempotent reject + later refunded: no double credit.
  const again = L.setOrderStatus(rejected.state, 'GS-W3', 'rejected');
  assert.equal(L.walletBalancePaise(again.state, '111'), 49900);
  const refunded = L.setOrderStatus(again.state, 'GS-W3', 'refunded');
  assert.equal(L.walletBalancePaise(refunded.state, '111'), 49900);
  assert.equal(L.isFirstPurchaseEligible(refunded.state, '111'), true);
});

test('FF/BGMI 70% only when payable after discount >= Rs.199; Premium unchanged', () => {
  const s = L.createState();
  assert.equal(L.draftOrder(s,'ff-520').offerReason,'below_minimum');
  assert.equal(L.draftOrder(s,'ff-520').payablePaise,40000);
  assert.equal(L.draftOrder(s,'ff-1060').payablePaise,36900);
  assert.equal(L.draftOrder(s,'ff-monthly').payablePaise,36900);
  assert.equal(L.draftOrder(s,'bgmi-360').offerReason,'below_minimum');
  assert.equal(L.draftOrder(s,'bgmi-720').payablePaise,36900);
  assert.equal(L.draftOrder(s,'bgmi-prime-plus').offerReason,'below_minimum');
  assert.equal(L.draftOrder(s,'premium-half-yearly').payablePaise,42900);
});
test('unpaid checkout expires 30m, releases budget+eligibility, cannot approve/deliver', () => {
  const made=L.createOrder(L.createState(),'premium-half-yearly',{telegramUserId:'u1',deliveryTarget:'@x'},{at:'2026-12-20T00:00:00Z'});
  assert.equal(L.statusLabel('pending_payment'),'Payment pending — order not placed yet');
  assert.throws(()=>L.setOrderStatus(made.state,made.order.id,'approved'));
  assert.throws(()=>L.setOrderStatus(made.state,made.order.id,'delivered',{deliveryNote:'done'}));
  const exp=L.expirePendingOrders(made.state,Date.parse('2026-12-20T00:31:00Z'));
  assert.equal(exp.changed,true); assert.equal(exp.state.orders[0].status,'cancelled');
  assert.equal(L.budgetSummary(exp.state).heldPaise,0);
  assert.equal(L.isFirstPurchaseEligible(exp.state,'u1'),true);
});

test('apology grant: +Rs.20 credit, 85% special offer, idempotent', () => {
  let state = L.createState();
  state.wallets['8478999026'] = 14900;
  const g1 = L.applyApologyGrant(state, '8478999026');
  assert.equal(g1.changed, true);
  assert.equal(g1.balancePaise, 16900);
  const g2 = L.applyApologyGrant(g1.state, '8478999026');
  assert.equal(g2.changed, false);
  assert.equal(g2.balancePaise, 16900, 'no double credit');
  assert.equal(L.specialOfferFor(g2.state, '8478999026').percent, 85);
  assert.equal(L.specialOfferFor(g2.state, 'someone-else'), null);
});

test('special offer 85% overrides 70%, any product, min Rs.199 waived', () => {
  let state = L.applyApologyGrant(L.createState(), 'u1').state;
  const half = L.draftOrder(state, 'premium-half-yearly', null, 'u1');
  assert.equal(half.payablePaise, 42900, 'Half Yearly Rs.429 even for special customer');
  assert.equal(half.specialOfferApplied, false, 'fixed Rs.429 does not consume special offer');
  assert.equal(half.firstPurchaseApplied, true);
  const small = L.draftOrder(state, 'ff-100', null, 'u1');
  assert.equal(small.belowOrderMinimum, true, 'small pack blocked by Rs.369 minimum');
  const other = L.draftOrder(state, 'premium-half-yearly', null, 'u2');
  assert.equal(other.payablePaise, 42900, 'everyone sees Half Yearly Rs.429');
});

test('special offer consumed on paid, restored on reject/failed', () => {
  let state = L.applyApologyGrant(L.createState(), 'u1').state;
  let made = L.createOrder(state, 'premium-annual',
    { telegramUserId: 'u1', deliveryTarget: '@x' }, { id: 'GS-SO1' });
  assert.equal(made.order.payablePaise, 36900, '85% Yearly clamped to Rs.369 minimum');
  state = made.state;
  assert.equal(L.specialOfferFor(state, 'u1'), null, 'pending order reserves offer');
  assert.equal(L.budgetSummary(state).heldPaise, made.order.discountPaise);
  state = L.setOrderStatus(state, 'GS-SO1', 'paid').state;
  assert.equal(state.specialOffers.u1.used, true, 'consumed on paid');
  assert.equal(L.draftOrder(state, 'premium-annual', null, 'u1').payablePaise, 71970);
  state = L.setOrderStatus(state, 'GS-SO1', 'rejected').state;
  assert.equal(state.specialOffers.u1.used, false, 'rejected restores offer');
  assert.equal(L.draftOrder(state, 'premium-annual', null, 'u1').payablePaise, 36900);
  assert.equal(L.budgetSummary(state).heldPaise, 0, 'budget reserve released');
  made = L.createOrder(state, 'premium-annual',
    { telegramUserId: 'u1', deliveryTarget: '@x' }, { id: 'GS-SO2' });
  state = L.setOrderStatus(made.state, 'GS-SO2', 'failed').state;
  assert.equal(state.specialOffers.u1.used, false, 'failed payment keeps offer');
});

test('yearly Rs.999 fixed price for special customer only, Half Yearly Rs.429', () => {
  let state = L.applyApologyGrant(L.createState(), '8478999026').state;
  const g1 = L.applyYearly649Grant(state, '8478999026');
  assert.equal(g1.changed, true);
  state = g1.state;
  const g2 = L.applyYearly649Grant(state, '8478999026');
  assert.equal(g2.changed, false, 'idempotent grant');
  const yearly = L.draftOrder(state, 'premium-annual', null, '8478999026');
  assert.equal(yearly.payablePaise, 99900, 'Yearly fixed Rs.999');
  assert.equal(yearly.discountPaise, 239900 - 99900);
  assert.equal(yearly.specialFixedPrice, true);
  assert.equal(yearly.offerMessage, '₹999 special price for you');
  const half = L.draftOrder(state, 'premium-half-yearly', null, '8478999026');
  assert.equal(half.payablePaise, 42900, 'Half Yearly Rs.429 for special customer too');
  assert.equal(half.specialOfferApplied, false);
  const other = L.draftOrder(state, 'premium-annual', null, 'someone-else');
  assert.equal(other.payablePaise, 71970, 'normal user Yearly first-purchase Rs.719.70');
  assert.equal(other.specialFixedPrice, undefined);
});

test('yearly Rs.999 consumed on paid, restored on reject; legacy Rs.649 grant upgraded', () => {
  let state = L.applyYearly649Grant(
    L.applyApologyGrant(L.createState(), 'u1').state, 'u1').state;
  const made = L.createOrder(state, 'premium-annual',
    { telegramUserId: 'u1', deliveryTarget: '@x' }, { id: 'GS-Y649' });
  assert.equal(made.order.payablePaise, 99900);
  state = L.setOrderStatus(made.state, 'GS-Y649', 'paid').state;
  assert.equal(state.specialOffers.u1.used, true, 'consumed on paid');
  assert.equal(L.draftOrder(state, 'premium-annual', null, 'u1').payablePaise, 71970);
  state = L.setOrderStatus(state, 'GS-Y649', 'rejected').state;
  assert.equal(state.specialOffers.u1.used, false, 'rejected restores deal');
  assert.equal(L.draftOrder(state, 'premium-annual', null, 'u1').payablePaise, 99900);
  // Legacy stored Rs.649 grant (live DB) reads as Rs.999.
  state.specialOffers.u1.fixedPayablePaise = 64900;
  assert.equal(L.specialOfferFor(state, 'u1').fixedPayablePaise, 99900);
  assert.equal(L.draftOrder(state, 'premium-annual', null, 'u1').payablePaise, 99900);
});

test('owner manual credit adds once with reason entry', () => {
  const state = L.createState();
  state.wallets['8529214387'] = 10000;
  const credit = { creditId: 'owner-manual-credit-2026-12-20-rs350',
    userId: '8529214387', amountPaise: 35000, reason: 'owner-manual-credit' };
  const r1 = L.applyManualCredit(state, credit);
  assert.equal(r1.changed, true);
  assert.equal(r1.balanceBeforePaise, 10000);
  assert.equal(r1.balanceAfterPaise, 45000);
  assert.equal(r1.state.manualCredits[credit.creditId].reason, 'owner-manual-credit');
  const r2 = L.applyManualCredit(r1.state, credit);
  assert.equal(r2.changed, false, 'repeat call never credits twice');
  assert.equal(L.walletBalancePaise(r2.state, '8529214387'), 45000);
});

test('owner copy grant is messages-only and idempotent', () => {
  const g1 = L.applyOwnerCopyGrant(L.createState(), '8529214387');
  assert.equal(g1.changed, true);
  assert.equal(g1.state.wallets['8529214387'], undefined, 'no wallet credit');
  assert.equal(g1.state.specialOffers['8529214387'], undefined, 'no offer');
  let state = L.markOwnerCopyMessageSent(g1.state, '8529214387', 1);
  state = L.markOwnerCopyMessageSent(state, '8529214387', 2);
  const g2 = L.applyOwnerCopyGrant(state, '8529214387');
  assert.equal(g2.changed, false, 'repeat call does nothing');
  assert.equal(g2.grant.message1Sent, true);
  assert.equal(g2.grant.message2Sent, true);
});

test('universal minimum payable Rs.369: all products, first/repeat/special', () => {
  const first = L.createState();
  const special = L.applyYearly649Grant(
    L.applyApologyGrant(L.createState(), 'sp').state, 'sp').state;
  for (const product of L.CATALOG) {
    for (const plan of product.plans) {
      for (const [state, uid] of [[first, 'new-user'], [special, 'sp']]) {
        const d = L.draftOrder(state, plan.id, null, uid);
        assert.ok(d.belowOrderMinimum || d.payablePaise >= 36900,
          plan.id + ' payable ' + d.payablePaise + ' below Rs.369');
        if (plan.pricePaise < 36900) assert.equal(d.belowOrderMinimum, true, plan.id);
      }
    }
  }
  // Repeat order (first purchase used): still never below Rs.369.
  let repeat = L.createOrder(L.createState(), 'premium-annual',
    { telegramUserId: 'r1', deliveryTarget: '@x' }, { id: 'GS-MIN1' }).state;
  repeat = L.setOrderStatus(repeat, 'GS-MIN1', 'paid').state;
  assert.equal(L.draftOrder(repeat, 'amazon-1000', null, 'r1').payablePaise, 100000);
  assert.equal(L.draftOrder(repeat, 'ff-100', null, 'r1').belowOrderMinimum, true);
  // Blocked checkout throws the exact English message, creates nothing.
  assert.throws(
    () => L.createOrder(L.createState(), 'ff-100',
      { telegramUserId: 'r1', deliveryTarget: '123' }, { id: 'GS-MIN2' }),
    (e) => e.code === 'BELOW_ORDER_MINIMUM' &&
      e.message === 'Minimum order amount is ₹369 — please choose a bigger pack');
  // Wallet deposit minimum stays Rs.149 (deposit is not an order).
  assert.equal(L.validateWalletDeposit(14900).ok, true);
});


test('broadcast recipients: orders+wallets+deposits+offers, admins/demo excluded, idempotent', () => {
  const state = L.createState();
  state.orders.push({ telegramUserId: '111' }, { telegramUserId: '999' }, { telegramUserId: null });
  state.wallets['222'] = 100; state.wallets['demo-user'] = 100;
  state.deposits.push({ telegramUserId: '333' }, { telegramUserId: '111' });
  state.specialOffers['444'] = { percent: 85 };
  const recipients = L.collectBroadcastRecipients(state, ['999']);
  assert.deepEqual(recipients, ['111', '222', '333', '444']);
  const g1 = L.applyBroadcastGrant(state, 'price-fix-2026-12-20', recipients);
  assert.equal(g1.changed, true);
  let next = L.markBroadcastRecipient(g1.state, 'price-fix-2026-12-20', '111', true);
  next = L.markBroadcastRecipient(next, 'price-fix-2026-12-20', '222', false);
  assert.deepEqual(L.broadcastSummary(next, 'price-fix-2026-12-20'),
    { total: 4, sent: 1, failed: 1, pending: 2, completed: false });
  const g2 = L.applyBroadcastGrant(next, 'price-fix-2026-12-20', ['555']);
  assert.equal(g2.changed, false, 'repeat call does not refreeze/resend');
  assert.equal(L.broadcastSummary(g2.state, 'price-fix-2026-12-20').total, 4);
  // Broadcast flag survives order transitions (syncState).
  const made = L.createOrder(next, 'premium-annual',
    { telegramUserId: '111', deliveryTarget: '@x' }, { id: 'GS-BC1' });
  assert.equal(L.broadcastSummary(made.state, 'price-fix-2026-12-20').sent, 1);
});

test('promo ORDER15: Yearly Rs.999 case-insensitive, overrides discounts', () => {
  const state = L.createState();
  state.specialOffers['8478999026'] = { percent: 85, used: false,
    fixedPricePlanId: 'premium-annual', fixedPayablePaise: 64900 };
  const draft = L.draftOrder(state, 'premium-annual', null, '8478999026', 'order15');
  assert.equal(draft.payablePaise, 99900);
  assert.equal(draft.promoApplied, true);
  assert.equal(draft.promoCode, 'ORDER15');
  assert.equal(draft.firstPurchaseApplied, false);
  assert.equal(draft.specialOfferApplied, false);
  const made = L.createOrder(state, 'premium-annual',
    { telegramUserId: '8478999026', deliveryTarget: '@x', promoCode: ' Order15 ' },
    { id: 'GS-PROMO1' });
  assert.equal(made.order.payablePaise, 99900);
  assert.equal(made.order.promoCode, 'ORDER15');
  assert.ok(L.formatOrderForTeam(made.order).includes('Promo code ORDER15'));
});

test('promo invalid / wrong product: clear error, price unchanged, order rejected', () => {
  const state = L.createState();
  const bad = L.draftOrder(state, 'premium-annual', null, '111', 'NOPE');
  assert.equal(bad.promoError, 'Invalid promo code. Please check the code and try again.');
  assert.equal(bad.payablePaise, L.draftOrder(state, 'premium-annual', null, '111').payablePaise);
  const wrong = L.draftOrder(state, 'premium-half-yearly', null, '111', 'ORDER15');
  assert.equal(wrong.promoError, 'This promo code is valid only for Telegram Premium Yearly.');
  assert.throws(
    () => L.createOrder(state, 'premium-annual',
      { telegramUserId: '111', deliveryTarget: '@x', promoCode: 'NOPE' }, { id: 'GS-PROMO2' }),
    (e) => e.code === 'INVALID_PROMO');
  assert.throws(
    () => L.createOrder(state, 'ff-1060',
      { telegramUserId: '111', deliveryTarget: '123', promoCode: 'ORDER15' }, { id: 'GS-PROMO3' }),
    (e) => e.code === 'INVALID_PROMO' && /only for Telegram Premium Yearly/.test(e.message));
});

test('voice grant idempotent and survives syncState', () => {
  const g1 = L.applyVoiceGrant(L.createState(), 'voice-1', '8478999026');
  assert.equal(g1.changed, true);
  assert.equal(L.applyVoiceGrant(g1.state, 'voice-1', '8478999026').changed, false);
  const sent = L.markVoiceSent(g1.state, 'voice-1');
  const made = L.createOrder(sent, 'premium-annual',
    { telegramUserId: '111', deliveryTarget: '@x' }, { id: 'GS-V1' });
  assert.equal(made.state.voiceGrants['voice-1'].voiceSent, true);
});
