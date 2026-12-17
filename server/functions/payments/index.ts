// Rolvo Market — payments server (Supabase Edge Function, Deno).
// Deploy: supabase functions deploy payments --no-verify-jwt   (see README.md → Going live)
//
// Real money (Stripe, live or test keys). Both need the caller's Supabase session (Authorization: Bearer <access token>):
//   { action: "offer_intent", msgId }       → { clientSecret, id, amount }   pay an accepted order form by card; the price is read from the database
//   { action: "wallet_topup", amount }      → { clientSecret, id }           add funds to the caller's Rolvo Wallet
//   Stripe webhook (Stripe-Signature header): the only thing that moves the ledger (market.sql → Part 7)
//     payment_intent.succeeded → market_card_paid · charge.refunded, charge.dispute.created, charge.dispute.closed → market_card_returned
//
// Creator payouts by Stripe Connect, Express accounts (written, never run; withdrawals are sent by hand for now):
//   connect_onboard { country, returnUrl } · connect_status · connect_dashboard · connect_payout { amount, instant }
//
// Older browser-only orders. The amount comes from the browser, so these refuse live keys, always:
//   stripe_intent · paypal_create · paypal_capture · connect_release
//
// Env: STRIPE_SECRET_KEY (a restricted rk_ key is enough: PaymentIntents write), STRIPE_WEBHOOK_SECRET,
//      WALLET_LIVE=true to allow live keys (also set wallet_mode to 'live' in market_settings),
//      ALLOWED_ORIGIN (default https://rolvo.market; several may be given, separated by commas),
//      SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (set by Supabase), PAYPAL_CLIENT_ID, PAYPAL_SECRET, PAYPAL_ENV=sandbox,
//      COMMISSION_PCT (10), CARD_FEE_PCT (2.9), CARD_FEE_FIXED (0.30), TOPUP_MIN (10), TOPUP_MAX (20000): keep in step with FEES in store.js.

const env = (k: string) => Deno.env.get(k) ?? "";
const origins = () => (env("ALLOWED_ORIGIN") || "https://rolvo.market").split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
// Only our own site may read the answers. The origin is echoed back when it is on the list.
const cors = (req: Request): Record<string, string> => { const o = req.headers.get("origin") ?? ""; return { "access-control-allow-origin": origins().includes(o) ? o : origins()[0], vary: "Origin",
  "access-control-allow-headers": "content-type, authorization, apikey, stripe-signature", "access-control-allow-methods": "POST, OPTIONS" }; };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const liveKey = () => /^(sk|rk)_live_/.test(env("STRIPE_SECRET_KEY"));   // restricted keys (rk_) move real money too
const isLive = () => liveKey() || env("PAYPAL_ENV") === "live";
// An error whose words are meant for the person paying. Anything else is logged here and answered with a plain sentence.
class Say extends Error {}

async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/${path}`, { ...init, headers: { apikey: env("SUPABASE_SERVICE_ROLE_KEY"), authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`, "content-type": "application/json", prefer: "return=representation", ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`db ${r.status}: ${await r.text()}`);
  return r.json();
}
// A database function. P0001 is `raise exception` in market.sql: a sentence written for people, so it may be shown.
async function rpc(fn: string, args: Record<string, unknown>) {
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: env("SUPABASE_SERVICE_ROLE_KEY"), authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`, "content-type": "application/json" }, body: JSON.stringify(args) });
  const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch { /* not JSON */ }
  if (!r.ok) throw j?.code === "P0001" ? new Say(String(j.message).replace(/^./, (c: string) => c.toUpperCase()) + ".") : new Error(`${fn} ${r.status}: ${t}`);
  return j;
}

// Older browser-only orders: the browser names the amount, so no setting lets this run with live keys.
const testOnly = () => { if (isLive()) throw new Say("This older kind of order can't take real payments. Start a new project with the creator."); };
function claimedAmount(claimed: number): number {
  testOnly();
  if (!Number.isFinite(claimed) || claimed < 1 || claimed > 100000) throw new Say("Bad amount");
  return Math.round(claimed);
}

const num = (k: string, d: number) => { const v = Number(env(k)); return env(k) !== "" && Number.isFinite(v) ? v : d; };
// What the client is charged, in cents: the order amount plus the card fee, grossed up so the order amount arrives whole.
const withCardFee = (amount: number) => Math.round(((amount + num("CARD_FEE_FIXED", 0.30)) / (1 - num("CARD_FEE_PCT", 2.9) / 100)) * 100);

// Who is calling: the Supabase session token → their market_profiles row.
async function caller(req: Request) {
  const r = await fetch(`${env("SUPABASE_URL")}/auth/v1/user`, { headers: { apikey: env("SUPABASE_SERVICE_ROLE_KEY"), authorization: req.headers.get("authorization") ?? "" } });
  if (!r.ok) throw new Say("Sign in first");
  const u = await r.json();
  const [p] = await db(`market_profiles?id=eq.${encodeURIComponent(u.id)}&select=id,role,is_creator,email,stripe_account`);
  if (!p) throw new Say("No account record for this sign-in");
  return p as { id: string; role: string | null; is_creator: boolean; email: string | null; stripe_account: string | null };
}
// One login can be on both sides, and `role` only says which side it joined first, so the creator side is is_creator.
const creatorOnly = (p: { is_creator: boolean }) => { if (!p.is_creator) throw new Say("Creator accounts only"); };
const usd = (list: { amount: number; currency: string }[] = []) => list.filter((x) => x.currency === "usd").reduce((n, x) => n + x.amount, 0) / 100;

// Throws when the row can't be written. The webhook then answers non-2xx and Stripe sends the event again, so a database
// hiccup can't lose a payment. `ref` is unique, so a repeat is ignored.
async function record(p: { order_id: string; kind: string; amount: number; method: string; ref: string; mode: string }) {
  if (!env("SUPABASE_SERVICE_ROLE_KEY")) return;
  await db("market_payments?on_conflict=ref", { method: "POST", headers: { prefer: "resolution=ignore-duplicates" }, body: JSON.stringify({ ...p, status: "succeeded" }) });
}

/* ---------- Stripe ---------- */
// o.account = act as that connected account (Stripe-Account header); o.idem = idempotency key so a retry can't pay twice.
async function stripe(path: string, params: Record<string, string> = {}, o: { get?: boolean; account?: string; idem?: string } = {}) {
  const headers: Record<string, string> = { authorization: `Bearer ${env("STRIPE_SECRET_KEY")}`, "content-type": "application/x-www-form-urlencoded" };
  if (o.account) headers["stripe-account"] = o.account;
  if (o.idem) headers["idempotency-key"] = o.idem;
  const r = await fetch(`https://api.stripe.com/v1/${path}`, o.get ? { headers } : { method: "POST", headers, body: new URLSearchParams(params) });
  const j = await r.json(); if (!r.ok) throw new Error(`stripe ${path}: ${j.error?.message ?? r.status}`); return j;
}
// Same length and every character equal, without stopping at the first difference.
const sameText = (a: string, b: string) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1)); return d === 0; };
async function verifyStripe(payload: string, header: string) {
  const secret = env("STRIPE_WEBHOOK_SECRET");
  if (!secret) throw new Say("Webhook secret not set");   // say so plainly; never check a signature against an empty secret
  const pairs = header.split(",").map((kv) => kv.trim().split("=") as [string, string]);
  const t = pairs.find(([k]) => k === "t")?.[1] ?? "";
  const sent = pairs.filter(([k]) => k === "v1").map(([, v]) => v);   // Stripe sends two v1 values while a secret is being rolled
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!sent.some((v) => sameText(hex, v)) || !(Math.abs(Date.now() / 1000 - Number(t)) <= 300)) throw new Say("Bad signature");
}

/* ---------- PayPal ---------- */
const ppBase = () => env("PAYPAL_ENV") === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
async function ppToken() {
  const r = await fetch(`${ppBase()}/v1/oauth2/token`, { method: "POST", headers: { authorization: "Basic " + btoa(`${env("PAYPAL_CLIENT_ID")}:${env("PAYPAL_SECRET")}`), "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials" });
  const j = await r.json(); if (!r.ok) throw new Error(j.error_description ?? "PayPal auth error"); return j.access_token as string;
}
async function pp(path: string, body: unknown) {
  const r = await fetch(`${ppBase()}${path}`, { method: "POST", headers: { authorization: `Bearer ${await ppToken()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error(j.message ?? "PayPal error"); return j;
}

async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const sigHeader = req.headers.get("stripe-signature");
    if (sigHeader) { // Stripe webhook
      const payload = await req.text(); await verifyStripe(payload, sigHeader);
      const ev = JSON.parse(payload);
      const o = ev.data.object, kind = o.metadata?.kind;
      if (ev.type === "payment_intent.succeeded" && ["wallet_topup", "offer"].includes(kind)) {
        if (o.livemode && env("WALLET_LIVE") !== "true") throw new Error("Live payments aren't switched on (WALLET_LIVE)");
        // What to credit was written on the PaymentIntent by this function (only the secret key can make one), and must be covered by
        // what Stripe says it collected. The database credits it once, however often Stripe repeats the event.
        const credit = Number(o.metadata.wallet_amount);
        if (!Number.isFinite(credit) || credit < 1 || o.currency !== "usd" || !o.metadata.user_id || (o.amount_received ?? 0) < Math.round(credit * 100)) throw new Error("Payment doesn't match what was asked for");
        await rpc("market_card_paid", { p_user: o.metadata.user_id, p_msg: kind === "offer" ? o.metadata.msg_id : null, p_amount: credit, p_ref: o.id, p_mode: o.livemode ? "live" : "test" });
      } else if (ev.type === "payment_intent.succeeded" && o.metadata?.order_id && !o.livemode) {
        await record({ order_id: o.metadata.order_id, kind, amount: Number(o.metadata.order_amount) || o.amount / 100, method: "card", ref: o.id, mode: "test" });
      } else if (ev.type === "charge.refunded" && o.payment_intent) {   // amount_refunded is the running total, so each step has its own reference
        await rpc("market_card_returned", { p_pi: o.payment_intent, p_kind: "refund", p_total: o.amount_refunded / 100, p_ref: `refund:${o.payment_intent}:${o.amount_refunded}` });
      } else if (ev.type === "charge.dispute.created" && o.payment_intent) {
        await rpc("market_card_returned", { p_pi: o.payment_intent, p_kind: "dispute", p_total: o.amount / 100, p_ref: o.id });
      } else if (ev.type === "charge.dispute.closed" && o.payment_intent && o.status === "won") {
        await rpc("market_card_returned", { p_pi: o.payment_intent, p_kind: "dispute_won", p_total: 0, p_ref: o.id });
      }   // anything else, such as a payment for another product on the same Stripe account, is acknowledged and ignored
      return json({ received: true });
    }
    const b = await req.json();

    /* ----- creator payouts (Stripe Connect) ----- */
    if (b.action === "connect_onboard") {
      const p = await caller(req); creatorOnly(p);
      const back = String(b.returnUrl ?? "");   // compared as an origin: "https://rolvo.market.evil.com" starts with our address too
      let from = ""; try { from = new URL(back).origin; } catch { /* not an address */ }
      if (!origins().includes(from)) throw new Say("Bad return address");
      let acct = p.stripe_account;
      if (!acct) {
        const country = String(b.country ?? "US").toUpperCase(); if (!/^[A-Z]{2}$/.test(country)) throw new Say("Bad country");
        const a = await stripe("accounts", { type: "express", country, ...(p.email ? { email: p.email } : {}), "capabilities[transfers][requested]": "true",
          ...(country !== "US" ? { "tos_acceptance[service_agreement]": "recipient" } : {}),   // cross-border: the account only receives transfers
          "settings[payouts][schedule][interval]": "manual",                                   // money stays in their balance until they press Withdraw
          "metadata[user_id]": p.id }, { idem: `acct:${p.id}` });
        acct = a.id as string;
        await db(`market_profiles?id=eq.${encodeURIComponent(p.id)}`, { method: "PATCH", body: JSON.stringify({ stripe_account: acct, payout_country: country }) });
      }
      const link = await stripe("account_links", { account: acct!, refresh_url: back, return_url: back, type: "account_onboarding" });
      return json({ url: link.url });
    }
    if (b.action === "connect_status") {
      const p = await caller(req); creatorOnly(p);
      if (!p.stripe_account) return json({ ready: false, submitted: false, available: 0, pending: 0, instant: 0, method: null });
      const a = await stripe(`accounts/${p.stripe_account}`, {}, { get: true });
      const bal = await stripe("balance", {}, { get: true, account: p.stripe_account });
      const ext = a.external_accounts?.data?.[0];
      await db(`market_profiles?id=eq.${encodeURIComponent(p.id)}`, { method: "PATCH", body: JSON.stringify({ payouts_ready: !!a.payouts_enabled }) }).catch(() => {});
      return json({ ready: !!a.payouts_enabled, submitted: !!a.details_submitted, available: usd(bal.available), pending: usd(bal.pending), instant: usd(bal.instant_available),
        method: ext ? { kind: ext.object === "card" ? "card" : "bank", label: ext.object === "card" ? `${ext.brand} debit` : (ext.bank_name ?? "Bank account"), last4: ext.last4 } : null });
    }
    if (b.action === "connect_dashboard") {
      const p = await caller(req); creatorOnly(p); if (!p.stripe_account) throw new Say("Add a payout method first");
      const l = await stripe(`accounts/${p.stripe_account}/login_links`, {});
      return json({ url: l.url });
    }
    if (b.action === "connect_payout") {
      const p = await caller(req); creatorOnly(p); if (!p.stripe_account) throw new Say("Add a payout method first");
      const amount = Number(b.amount); if (!Number.isFinite(amount) || amount < 1) throw new Say("Bad amount");
      // Stripe refuses anything above the available balance, so the balance can't be overdrawn from here.
      const po = await stripe("payouts", { amount: String(Math.round(amount * 100)), currency: "usd", method: b.instant ? "instant" : "standard", description: "Rolvo withdrawal" }, { account: p.stripe_account });
      return json({ id: po.id, status: po.status, arrival: po.arrival_date });
    }
    if (b.action === "connect_release") {
      await caller(req);
      testOnly();
      if (!b.orderId || !["deposit", "balance"].includes(b.kind)) throw new Say("orderId and kind required");
      const amount = Number(b.amount); if (!Number.isFinite(amount) || amount < 1 || amount > 100000) throw new Say("Bad amount");
      const [c] = await db(`market_profiles?creator_local_id=eq.${encodeURIComponent(String(b.creatorId))}&is_creator=is.true&select=stripe_account`);
      if (!c?.stripe_account) throw new Error("The creator hasn't added a payout method yet; the money stays in escrow");
      const net = Math.round(amount * (1 - num("COMMISSION_PCT", 10) / 100) * 100);
      const t = await stripe("transfers", { amount: String(net), currency: "usd", destination: c.stripe_account, transfer_group: b.orderId, "metadata[order_id]": b.orderId, "metadata[kind]": b.kind }, { idem: `release:${b.orderId}:${b.kind}` });
      return json({ id: t.id });
    }

    /* ----- card payments: an order form, or funds for the wallet. The payer pays the card fee on top. Nothing is credited here:
       that happens in the webhook above, from what Stripe collected. ----- */
    if (b.action === "wallet_topup" || b.action === "offer_intent") {
      const p = await caller(req), offer = b.action === "offer_intent";
      if (liveKey() && env("WALLET_LIVE") !== "true") throw new Say("Card payments aren't open yet.");
      const msg = String(b.msgId ?? ""); if (offer && !/^[0-9a-f-]{36}$/i.test(msg)) throw new Say("Which order form?");
      const asked = Math.round(Number(b.amount));
      if (!offer && (!Number.isFinite(asked) || asked < num("TOPUP_MIN", 10) || asked > num("TOPUP_MAX", 20000))) throw new Say("Bad amount");
      const ok = await rpc("market_card_begin", { p_user: p.id, p_msg: offer ? msg : null });   // may they pay, how much, and not too many tries
      // Never charge a card in one mode while the site's ledger counts another: the money would be taken and not show up.
      if (ok.mode !== (liveKey() ? "live" : "test")) throw new Say("Card payments aren't open yet.");
      const amount = offer ? Number(ok.price) : asked;
      if (!(amount >= 1)) throw new Say("Bad amount");
      const pi = await stripe("payment_intents", { amount: String(withCardFee(amount)), currency: "usd",
        "automatic_payment_methods[enabled]": "true", "automatic_payment_methods[allow_redirects]": "never",   // the card form stays on the page; methods that leave it would need a return page
        "metadata[kind]": offer ? "offer" : "wallet_topup", "metadata[user_id]": p.id, "metadata[wallet_amount]": String(amount), ...(offer ? { "metadata[msg_id]": msg } : {}),
        ...(p.email ? { receipt_email: p.email } : {}), description: offer ? `Rolvo order · ${String(ok.title ?? "").slice(0, 80)}` : `Rolvo Wallet top-up · $${amount}` });
      return json({ clientSecret: pi.client_secret, id: pi.id, amount });
    }

    testOnly(); await caller(req);   // everything below is the older, test-only kind
    if (!b.orderId || !["deposit", "balance"].includes(b.kind)) return json({ error: "orderId and kind required" }, 400);
    if (b.action === "stripe_intent") {
      const amount = claimedAmount(Number(b.amount));
      const pi = await stripe("payment_intents", { amount: String(withCardFee(amount)), currency: "usd", "metadata[order_amount]": String(amount), "automatic_payment_methods[enabled]": "true", transfer_group: b.orderId, "metadata[order_id]": b.orderId, "metadata[kind]": b.kind, description: `Rolvo ${b.kind} · ${b.orderId}` });
      return json({ clientSecret: pi.client_secret, id: pi.id });
    }
    if (b.action === "paypal_create") {
      const amount = claimedAmount(Number(b.amount));
      const o = await pp("/v2/checkout/orders", { intent: "CAPTURE", purchase_units: [{ reference_id: b.orderId, custom_id: b.kind, description: `Rolvo ${b.kind}`, amount: { currency_code: "USD", value: (withCardFee(amount) / 100).toFixed(2) } }] });
      return json({ id: o.id });
    }
    if (b.action === "paypal_capture") {
      const c = await pp(`/v2/checkout/orders/${encodeURIComponent(b.paypalOrderId)}/capture`, {});
      const cap = c.purchase_units?.[0]?.payments?.captures?.[0];
      // Which order and which part this money was for is what paypal_create wrote on the PayPal order, not what the browser says now:
      // otherwise a small payment made for one order could be recorded against another.
      const pu = c.purchase_units?.[0]; const kind = cap?.custom_id ?? pu?.custom_id;
      if (c.status === "COMPLETED" && cap) {
        if (!pu?.reference_id || !["deposit", "balance"].includes(kind)) throw new Error("PayPal didn't say which order this payment was for");
        await record({ order_id: pu.reference_id, kind, amount: Number(cap.amount.value), method: "paypal", ref: cap.id, mode: env("PAYPAL_ENV") === "live" ? "live" : "test" });
      }
      return json({ status: c.status, captureId: cap?.id });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    if (e instanceof Say) return json({ error: e.message }, 400);
    console.error("payments:", (e as Error).message);   // details stay in the function's log; a webhook that fails is sent again by Stripe
    return json({ error: "Something went wrong with the payment service. Nothing was charged by this step; try again in a minute." }, 500);
  }
}
Deno.serve(async (req) => {
  const res = req.method === "OPTIONS" ? new Response(null) : await handle(req);
  for (const [k, v] of Object.entries(cors(req))) res.headers.set(k, v);
  return res;
});
