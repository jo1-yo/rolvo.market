// The payments Edge Function, with Supabase, Stripe and PayPal stubbed. Nothing here touches the network.
import test from "node:test";
import assert from "node:assert/strict";
import { loadPayments, loadStore, stripeSignature } from "./helpers.mjs";

const BASE = { SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "service", STRIPE_SECRET_KEY: "sk_test_x", PAYPAL_ENV: "sandbox" };
const succeeded = JSON.stringify({ type: "payment_intent.succeeded", data: { object: { id: "pi_1", amount: 61833, livemode: false, metadata: { order_id: "ord_a", kind: "deposit", order_amount: "600" } } } });
const recorded = f => f.calls.filter(c => c.url.includes("market_payments")).map(c => JSON.parse(c.init.body));

test("webhook: refused when no webhook secret is set", async () => {
  const f = loadPayments(BASE, [["market_payments", () => []]]);
  const r = await f.post(succeeded, { "stripe-signature": await stripeSignature(succeeded, "anything") });
  assert.equal(r.status, 400); assert.match(r.body.error, /Webhook secret not set/);
  assert.equal(recorded(f).length, 0, "an unsigned 'payment succeeded' must not be recorded");
});

test("webhook: a wrong or stale signature is refused, a good one records the payment once", async () => {
  const env = { ...BASE, STRIPE_WEBHOOK_SECRET: "whsec_test" };
  const bad = loadPayments(env, [["market_payments", () => []]]);
  assert.equal((await bad.post(succeeded, { "stripe-signature": await stripeSignature(succeeded, "whsec_other") })).status, 400);
  assert.equal((await bad.post(succeeded, { "stripe-signature": await stripeSignature(succeeded, "whsec_test", Math.floor(Date.now() / 1000) - 3600) })).status, 400);
  assert.equal((await bad.post(succeeded, { "stripe-signature": "v1=abc" })).status, 400);
  assert.equal(recorded(bad).length, 0);

  const ok = loadPayments(env, [["market_payments", () => []]]);
  const r = await ok.post(succeeded, { "stripe-signature": await stripeSignature(succeeded, "whsec_test") });
  assert.equal(r.status, 200);
  assert.deepEqual(recorded(ok), [{ order_id: "ord_a", kind: "deposit", amount: 600, method: "card", ref: "pi_1", mode: "test", status: "succeeded" }]);
});

test("webhook: if the payment can't be written, Stripe is told to send it again", async () => {
  const f = loadPayments({ ...BASE, STRIPE_WEBHOOK_SECRET: "whsec_test" }, [["market_payments", () => new Response("down", { status: 503 })]]);
  const r = await f.post(succeeded, { "stripe-signature": await stripeSignature(succeeded, "whsec_test") });
  assert.notEqual(r.status, 200);
});

test("PayPal capture is recorded against the order PayPal was paid for, not the one the browser names", async () => {
  const f = loadPayments({ ...BASE, PAYPAL_CLIENT_ID: "id", PAYPAL_SECRET: "s" }, [
    ["/auth/v1/user", () => ({ id: "u1" })], ["market_profiles", () => [{ id: "u1" }]],
    ["/v1/oauth2/token", () => ({ access_token: "t" })],
    ["/capture", () => ({ status: "COMPLETED", purchase_units: [{ reference_id: "ord_cheap", payments: { captures: [{ id: "cap_1", custom_id: "deposit", amount: { value: "31.20" } }] } }] })],
    ["market_payments", () => []],
  ]);
  const r = await f.post({ action: "paypal_capture", paypalOrderId: "PP1", orderId: "ord_expensive", kind: "balance" }, { authorization: "Bearer x" });
  assert.equal(r.status, 200);
  const [row] = recorded(f);
  assert.equal(row.order_id, "ord_cheap");
  assert.equal(row.kind, "deposit");
});

test("payouts: the creator side is is_creator, whichever side the login joined first", async () => {
  const profile = p => [["/auth/v1/user", () => ({ id: "u1" })], ["market_profiles", () => [{ id: "u1", email: "a@b.c", stripe_account: null, ...p }]]];
  const both = loadPayments(BASE, profile({ role: "client", is_creator: true }));
  assert.equal((await both.post({ action: "connect_status" }, { authorization: "Bearer x" })).status, 200);
  const clientOnly = loadPayments(BASE, profile({ role: "client", is_creator: false }));
  const r = await clientOnly.post({ action: "connect_status" }, { authorization: "Bearer x" });
  assert.equal(r.status, 400); assert.match(r.body.error, /Creator accounts only/);
});

test("payouts: no session, no answer", async () => {
  const f = loadPayments(BASE, [["/auth/v1/user", () => new Response("{}", { status: 401 })]]);
  for (const action of ["connect_onboard", "connect_status", "connect_dashboard", "connect_payout", "connect_release"])
    assert.equal((await f.post({ action })).status, 400, action);
  assert.equal(f.calls.filter(c => c.url.includes("stripe.com")).length, 0);
});

test("a release looks the creator up on the creator side of the account", async () => {
  const f = loadPayments(BASE, [
    ["/auth/v1/user", () => ({ id: "u1" })],
    ["creator_local_id=eq.c_abc", () => [{ stripe_account: "acct_1" }]],
    ["market_profiles", () => [{ id: "u1", role: "client", is_creator: false, stripe_account: null }]],
    ["stripe.com/v1/transfers", () => ({ id: "tr_1" })],
  ]);
  const r = await f.post({ action: "connect_release", orderId: "ord_a", kind: "deposit", amount: 600, creatorId: "c_abc" }, { authorization: "Bearer x" });
  assert.deepEqual(r.body, { id: "tr_1" });
  const sent = new URLSearchParams(f.calls.find(c => c.url.includes("transfers")).init.body);
  assert.equal(sent.get("amount"), "54000", "$600 minus 10% commission, in cents");
  assert.equal(sent.get("destination"), "acct_1");
});

test("older orders, whose amount comes from the browser, never run with live keys, restricted keys included", async () => {
  for (const STRIPE_SECRET_KEY of ["sk_live_x", "rk_live_x"]) for (const extra of [{}, { ORDERS_IN_DB: "true", WALLET_LIVE: "true" }]){
    const f = loadPayments({ ...BASE, STRIPE_SECRET_KEY, ...extra }, WHO);
    for (const action of ["stripe_intent", "paypal_create", "paypal_capture", "connect_release"])
      assert.equal((await f.post({ action, orderId: "ord_a", kind: "deposit", amount: 600, creatorId: "c" }, { authorization: "Bearer x" })).status, 400, action);
    assert.equal(f.calls.filter(c => /stripe\.com|paypal\.com/.test(c.url)).length, 0);
  }
});

test("the function charges exactly what the site shows (FEES in store.js = the function's defaults)", () => {
  const { FEES, cardFee } = loadStore();
  const f = loadPayments(BASE);
  for (const amt of [1, 30, 600, 1400, 25000])
    assert.equal(f.get("withCardFee")(amt), Math.round((amt + cardFee(amt)) * 100), `card charge for a $${amt} order`);
  assert.equal(f.get("num")("COMMISSION_PCT", 10), FEES.commission * 100);
});

/* ---------- real card payments: wallet top-ups and order forms ---------- */
const WHO = [["/auth/v1/user", () => ({ id: "u1" })], ["market_profiles", () => [{ id: "u1", role: "client", is_creator: false, stripe_account: null, email: "a@b.co" }]]];
const MSG = "11111111-2222-4333-8444-555555555555", AUTH = { authorization: "Bearer x" };
const begin = (mode, o = {}) => ["rpc/market_card_begin", () => ({ mode, price: null, title: null, ...o })];
const intent = ["stripe.com/v1/payment_intents", () => ({ id: "pi_w1", client_secret: "cs" })];
const sentTo = (f, part) => f.calls.filter(c => c.url.includes(part));
const form = f => new URLSearchParams(sentTo(f, "payment_intents")[0].init.body);

test("wallet top-up: the payer is charged the amount plus the card fee, and the amount is written on the payment", async () => {
  const f = loadPayments(BASE, [...WHO, begin("test"), intent]);
  const r = await f.post({ action: "wallet_topup", amount: 100 }, AUTH);
  assert.deepEqual(r.body, { clientSecret: "cs", id: "pi_w1", amount: 100 });
  const sent = form(f);
  assert.equal(sent.get("amount"), "10330", "$100 + 2.9% + $0.30, grossed up");
  assert.equal(sent.get("metadata[wallet_amount]"), "100"); assert.equal(sent.get("metadata[user_id]"), "u1");
  assert.equal(sent.get("automatic_payment_methods[allow_redirects]"), "never");
});

test("order form: the price comes from the database, whatever the browser says", async () => {
  const f = loadPayments(BASE, [...WHO, begin("test", { price: 600, title: "Film" }), intent]);
  const r = await f.post({ action: "offer_intent", msgId: MSG, amount: 1, price: 1 }, AUTH);
  assert.equal(r.body.amount, 600);
  assert.equal(form(f).get("amount"), "61823"); assert.equal(form(f).get("metadata[msg_id]"), MSG);
  assert.deepEqual(JSON.parse(sentTo(f, "market_card_begin")[0].init.body), { p_user: "u1", p_msg: MSG }, "the payer is the session's account");
  assert.equal((await f.post({ action: "offer_intent", msgId: "x' or 1=1" }, AUTH)).status, 400);
});

test("card payments: need a session, stay inside the limits, and the keys must match the ledger's mode", async () => {
  const anon = loadPayments(BASE, [["/auth/v1/user", () => new Response("{}", { status: 401 })]]);
  for (const action of ["wallet_topup", "offer_intent", "stripe_intent", "paypal_create", "paypal_capture"])
    assert.equal((await anon.post({ action, amount: 100, msgId: MSG, orderId: "o", kind: "deposit" })).status, 400, action);
  assert.equal(sentTo(anon, "stripe.com").length, 0);
  const f = loadPayments(BASE, [...WHO, begin("test"), intent]);
  for (const amount of [0, 9, 20001, "x"]) assert.equal((await f.post({ action: "wallet_topup", amount }, AUTH)).status, 400, String(amount));
  for (const [key, live, mode, ok] of [["sk_live_x", "", "live", false], ["rk_live_x", "", "live", false], ["sk_live_x", "true", "demo", false], ["sk_live_x", "true", "test", false], ["sk_test_x", "", "live", false], ["sk_live_x", "true", "live", true], ["rk_live_x", "true", "live", true]]){
    const g = loadPayments({ ...BASE, STRIPE_SECRET_KEY: key, WALLET_LIVE: live }, [...WHO, begin(mode), intent]);
    assert.equal((await g.post({ action: "wallet_topup", amount: 100 }, AUTH)).status, ok ? 200 : 400, `${key} WALLET_LIVE=${live} ledger=${mode}`);
    assert.equal(sentTo(g, "stripe.com").length, ok ? 1 : 0);
  }
});

test("errors: a refusal from the database is shown, anything internal is not", async () => {
  const no = (code, message) => loadPayments(BASE, [...WHO, ["rpc/market_card_begin", () => new Response(JSON.stringify({ code, message }), { status: 400 })]]).post({ action: "wallet_topup", amount: 100 }, AUTH);
  assert.equal((await no("P0001", "too many payment attempts: try again later")).body.error, "Too many payment attempts: try again later.");
  const bad = await no("42P01", "relation public.secret_table does not exist");
  assert.equal(bad.status, 500); assert.doesNotMatch(bad.body.error, /secret_table/);
});

test("only our own site is answered across origins, and a look-alike return address is refused", async () => {
  const f = loadPayments(BASE, [["/auth/v1/user", () => ({ id: "u1" })], ["market_profiles", () => [{ id: "u1", is_creator: true, stripe_account: "acct_1" }]], ["account_links", () => ({ url: "https://connect.stripe.com/x" })]]);
  assert.equal((await f.post({}, { origin: "https://evil.example" })).headers.get("access-control-allow-origin"), "https://rolvo.market");
  for (const [returnUrl, status] of [["https://rolvo.market/creator/", 200], ["https://rolvo.market.evil.com/", 400], ["https://rolvo.market@evil.com/", 400], ["javascript:alert(1)", 400]])
    assert.equal((await f.post({ action: "connect_onboard", returnUrl }, AUTH)).status, status, returnUrl);
});

const event = (type, object) => JSON.stringify({ type, data: { object } });
const paidEvent = (o = {}, md = {}) => event("payment_intent.succeeded", { id: "pi_w1", amount: 10330, amount_received: 10330, currency: "usd", livemode: false, metadata: { kind: "wallet_topup", user_id: "u1", wallet_amount: "100", ...md }, ...o });
const hook = env => { const f = loadPayments({ ...BASE, STRIPE_WEBHOOK_SECRET: "whsec_test", ...env }, [["rpc/market_card_", () => "ok"]]);
  return { send: async ev => f.post(ev, { "stripe-signature": await stripeSignature(ev, "whsec_test") }), rows: () => f.calls.map(c => JSON.parse(c.init.body)) }; };

test("webhook: credits what was paid for, in the payment's own mode, and never more than Stripe collected", async () => {
  let w = hook(); assert.equal((await w.send(paidEvent())).status, 200);
  assert.deepEqual(w.rows(), [{ p_user: "u1", p_msg: null, p_amount: 100, p_ref: "pi_w1", p_mode: "test" }]);
  w = hook(); await w.send(paidEvent({}, { kind: "offer", msg_id: MSG })); assert.equal(w.rows()[0].p_msg, MSG);
  w = hook(); assert.notEqual((await w.send(paidEvent({ livemode: true }))).status, 200); assert.equal(w.rows().length, 0, "live money needs WALLET_LIVE");
  w = hook({ WALLET_LIVE: "true" }); assert.equal((await w.send(paidEvent({ livemode: true }))).status, 200); assert.equal(w.rows()[0].p_mode, "live");
  for (const o of [{ amount_received: 5000 }, { currency: "jpy" }, { amount_received: undefined }]){ w = hook(); assert.notEqual((await w.send(paidEvent(o))).status, 200); assert.equal(w.rows().length, 0, JSON.stringify(o)); }
});

test("webhook: refunds and disputes reach the ledger; another product's payment on the same Stripe account is ignored", async () => {
  const w = hook();
  await w.send(event("charge.refunded", { payment_intent: "pi_1", amount_refunded: 10330 }));
  await w.send(event("charge.dispute.created", { id: "dp_1", payment_intent: "pi_1", amount: 10330 }));
  await w.send(event("charge.dispute.closed", { id: "dp_1", payment_intent: "pi_1", amount: 10330, status: "won" }));
  await w.send(event("charge.dispute.closed", { id: "dp_2", payment_intent: "pi_1", amount: 10330, status: "lost" }));
  assert.equal((await w.send(event("payment_intent.succeeded", { id: "pi_other", amount: 500, metadata: {} }))).status, 200);
  assert.deepEqual(w.rows().map(r => [r.p_kind, r.p_total, r.p_ref]), [["refund", 103.3, "refund:pi_1:10330"], ["dispute", 103.3, "dp_1"], ["dispute_won", 0, "dp_1"]]);
});
