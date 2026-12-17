/* Rolvo Market — money in and money out.
   In (pay): the client pays the order amount plus the card processing fee (FEES.card). Live: Stripe Payment Element; the server
   function (CONFIG.paymentsUrl → server/functions/payments) works out the amount and makes the PaymentIntent. The money sits in
   the platform's Stripe balance until a release. PayPal only appears if paypalClientId is set, and PayPal money can't be paid
   out through Stripe, so leave it off while creators are paid with Stripe Connect.
   Out (Payouts): each creator has a Stripe Connect Express account. Stripe's own pages collect their bank account or debit card
   and ID; releases are transfers into that account; "Withdraw" is a payout from it. Rolvo never sees card or bank numbers.
   Demo (no keys): the same screens over the local ledger, nothing charged or sent. */
const loaded = {};
const loadScript = src => loaded[src] ||= new Promise((ok, fail) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => { delete loaded[src]; fail(new Error("Couldn't load " + src)); }; document.head.append(s); });
async function payApi(body){
  let token = CONFIG.supabaseKey; const sb = typeof Auth !== "undefined" && Auth.client();   // the signed-in session tells the server who is asking
  if (sb){ const { data } = await sb.auth.getSession(); if (data.session) token = data.session.access_token; }
  const r = await fetch(CONFIG.paymentsUrl, { method: "POST", headers: { "content-type": "application/json", ...(CONFIG.supabaseKey ? { apikey: CONFIG.supabaseKey, authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Payment server error (" + r.status + ")"); return j;
}
const payIcon = which => { const s = h("span", { class: "pmicon", "aria-hidden": "true" }); s.innerHTML = which === "card"
  ? '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 9.5h19M6 15h4"/></svg>'
  : '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="#009cde" d="M9.4 21H5.9a.6.6 0 0 1-.6-.7L7.9 3.6c.1-.4.4-.6.8-.6h6c2.9 0 4.8 1.6 4.3 4.5-.6 3.6-3 5.2-6.4 5.2h-1.6c-.4 0-.7.3-.8.7z"/><path fill="#012169" d="M17.6 7.9c.9.6 1.4 1.7 1.1 3.3-.5 3.1-2.6 4.6-5.6 4.6h-.6c-.4 0-.7.3-.8.7l-.8 4.5H8a.5.5 0 0 1-.5-.6l.3-1.7"/></svg>'; return s; };

function pay(o, amt, label, done){
  // An order that lives only in this browser names its own amount, so a real account never pays through it.
  const who = DB.me(); if (LIVE.auth && who && who.cloudId) return toast("This older project can't take payments. Start a new project with the creator.");
  // A browser-only order whose form says "Rolvo Wallet" is paid from the demo wallet in this browser.
  if (!o.cloud && o.terms && o.terms.method === "wallet" && Wallet.local) return Wallet.load().then(w => {
    const short = cents(amt - w.balance);
    openSheet([phead(label + " · " + money(amt), o.title),
      h("div", { class: "kv" }, h("dt", null, label), h("dd", null, money(amt)), h("dt", null, "From"), h("dd", null, "Rolvo Wallet · demo"), h("dt", null, "Balance"), h("dd", null, money(w.balance))),
      short > 0 ? h("button", { class: "btn primary big", onclick: () => Wallet.sheet(() => pay(o, amt, label, done), short) }, "Add " + money(short) + " to pay")
        : h("button", { class: "btn primary big", onclick: () => { Wallet.spendLocal(amt, o.title); done({ method: "wallet", ref: "wallet_demo_" + Math.random().toString(36).slice(2, 8), mode: "demo", fee: 0 }); closeSheet(); toast(label + " paid from your wallet (demo)."); render(); } }, "Pay " + money(amt)),
      h("p", { class: "hint" }, "Demo balance. No real money moves.")]);
  });
  let method = "card"; let stripeEls = null;
  const fee = cardFee(amt), total = cents(amt + fee);
  const body = h("div", { class: "paybody" });
  const finish = pm => { done({ ...pm, fee }); closeSheet(); toast(label + " paid with " + (pm.method === "paypal" ? "PayPal" : "card") + ". Held in escrow."); render(); };
  const busy = (btn, on, text) => { btn.disabled = on; if (text) btn.textContent = text; };
  const draw = async () => {
    body.replaceChildren();
    if (method === "card"){
      if (LIVE.stripe){
        const mount = h("div", { class: "stripe-el" }, h("p", { class: "hint" }, "Loading secure card form…"));
        const btn = h("button", { class: "btn primary big", disabled: true }, "Pay " + money(total));
        const err = h("p", { class: "hint warn" });
        body.append(mount, err, btn);
        try {
          await loadScript("https://js.stripe.com/v3/");
          const { clientSecret } = await payApi({ action: "stripe_intent", orderId: o.id, kind: label.toLowerCase(), amount: amt, currency: "usd" });
          const stripe = Stripe(CONFIG.stripePk);
          stripeEls = stripe.elements({ clientSecret, appearance: { theme: "stripe", variables: { colorPrimary: "#26251e", colorBackground: "#ffffff", colorText: "#26251e", borderRadius: "6px", fontFamily: "system-ui, sans-serif" } } });
          mount.replaceChildren(); stripeEls.create("payment", { layout: "tabs" }).mount(mount); btn.disabled = false;
          btn.onclick = async () => { busy(btn, true, "Processing…"); err.textContent = "";
            const { error, paymentIntent } = await stripe.confirmPayment({ elements: stripeEls, redirect: "if_required" });
            if (error) { err.textContent = error.message; return busy(btn, false, "Pay " + money(total)); }
            // "processing" is not paid yet: the order moves on only once Stripe says "succeeded"
            let pi = paymentIntent;
            for (let i = 0; pi && pi.status === "processing" && i < 10; i++){ busy(btn, true, "Waiting for your bank…"); await new Promise(r => setTimeout(r, 2000)); pi = (await stripe.retrievePaymentIntent(clientSecret)).paymentIntent || pi; }
            if (pi && pi.status === "succeeded") finish({ method: "card", ref: pi.id, mode: "live" });
            else if (pi && pi.status === "processing") { err.textContent = "Your bank is still processing this payment. Please don't pay again; the order will move on once the payment clears."; busy(btn, true, "Processing…"); }
            else busy(btn, false, "Pay " + money(total)); };
        } catch (e) { mount.replaceChildren(); err.textContent = e.message; }
      } else {
        const btn = h("button", { class: "btn primary big", onclick: () => { busy(btn, true, "Processing…"); setTimeout(() => finish({ method: "card", ref: "pi_demo_" + Math.random().toString(36).slice(2, 10), mode: "demo" }), 900); } }, "Pay " + money(total) + " by card");
        body.append(h("div", { class: "demo-pay" }, payIcon("card"), h("div", null, h("b", null, "Stripe isn't connected yet"), h("span", null, "Live, a Stripe card form appears here (Visa, Mastercard, Amex, Apple Pay, Google Pay). Nothing is charged in demo mode."))), btn);
      }
    } else {
      if (LIVE.paypal){
        const mount = h("div", { class: "pp-el" }, h("p", { class: "hint" }, "Loading PayPal…")); const err = h("p", { class: "hint warn" });
        body.append(mount, err);
        try {
          await loadScript(`https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(CONFIG.paypalClientId)}&currency=USD&intent=capture&components=buttons&disable-funding=card,credit,paylater,venmo`);
          mount.replaceChildren();
          paypal.Buttons({ style: { layout: "vertical", color: "black", shape: "rect", label: "pay", height: 46 },
            createOrder: async () => (await payApi({ action: "paypal_create", orderId: o.id, kind: label.toLowerCase(), amount: amt, currency: "USD" })).id,
            onApprove: async d => { const r = await payApi({ action: "paypal_capture", paypalOrderId: d.orderID, orderId: o.id, kind: label.toLowerCase() });
              if (r.status === "COMPLETED") finish({ method: "paypal", ref: r.captureId || d.orderID, mode: "live" }); else err.textContent = "PayPal didn't complete the payment (" + r.status + ")."; },
            onError: e => { err.textContent = (e && e.message) || "PayPal error."; } }).render(mount);
        } catch (e) { mount.replaceChildren(); err.textContent = e.message; }
      } else {
        const btn = h("button", { class: "btn big ppbtn", onclick: () => { busy(btn, true, "Waiting for PayPal approval…"); setTimeout(() => finish({ method: "paypal", ref: "PAYID-DEMO-" + Math.random().toString(36).slice(2, 8).toUpperCase(), mode: "demo" }), 1100); } }, payIcon("paypal"), "Pay with PayPal");
        body.append(h("div", { class: "demo-pay" }, payIcon("paypal"), h("div", null, h("b", null, "PayPal isn't connected yet"), h("span", null, "Live, this opens PayPal to approve, then we capture the payment server-side. Nothing is charged in demo mode."))), btn);
      }
    }
  };
  const seg = !CONFIG.paypalClientId ? null : h("div", { class: "seg pm", role: "tablist" }, ...[["card", "Card"], ["paypal", "PayPal"]].map(([k, l]) => h("button", { type: "button", role: "tab", "aria-selected": String(method === k), onclick: e => { method = k; for (const b of seg.children) b.setAttribute("aria-selected", String(b === e.currentTarget)); draw(); } }, payIcon(k), l)));
  openSheet([phead(label + " · " + money(amt), o.title),
    h("div", { class: "kv" }, h("dt", null, label), h("dd", null, money(amt)), h("dt", null, "Card processing"), h("dd", null, money(fee)), h("dt", null, "Total today"), h("dd", null, h("b", { style: { fontWeight: 500 } }, money(total))),
      h("dt", null, "Paid to"), h("dd", null, "Rolvo escrow, not the creator"), h("dt", null, "Released"), h("dd", null, label === "Deposit" ? "to " + DB.nameOf(o.creatorId) + " when you pass the first cut; refunded if it fails" : "to " + DB.nameOf(o.creatorId) + " now, with the clean master")),
    ...(seg ? [seg] : []), body,
    h("p", { class: "hint" }, "Card processing is the payment processor's fee, passed on at cost. Cards are handled by Stripe; Rolvo never sees your card number.")]);
  draw();
}

/* ---------- money out ---------- */
const Payouts = {
  live(){ return LIVE.stripe; },
  /* { available, pending, earned, withdrawn, method: { kind, label, last4, instant } | null, ready, mode } */
  async status(c){
    const w = DB.wallet(c.id);
    if (!this.live()) return { ...w, method: c.payout || null, ready: !!c.payout, mode: "demo" };
    const s = await payApi({ action: "connect_status" });   // balances and payout method come from Stripe, not from this browser
    return { available: s.available || 0, pending: cents((s.pending || 0) + w.pending), earned: w.earned, withdrawn: w.withdrawn,
      method: s.method ? { ...s.method, instant: s.method.kind === "card" } : null, ready: !!s.ready, submitted: !!s.submitted, mode: "live" };
  },
  async setup(country){ const { url } = await payApi({ action: "connect_onboard", country, returnUrl: location.href }); location.href = url; },   // Stripe's hosted onboarding
  async manage(){ const { url } = await payApi({ action: "connect_dashboard" }); window.open(url, "_blank", "noopener"); },
  /* returns an error message, or null when the withdrawal went through */
  async withdraw(c, amount, instant){
    if (!this.live()) return DB.withdraw(c.id, amount, instant);
    try {
      const r = await payApi({ action: "connect_payout", amount, instant });
      const fee = instant ? cents(amount * FEES.instant) : 0;
      DB.ledger({ type: "payout", amount: cents(amount), fee, net: cents(amount - fee), from: c.id, to: "bank", speed: instant ? "instant" : "standard", method: "Stripe", status: r.status, ref: r.id, mode: "live" });
      DB.save(); return null;
    } catch (e) { return e.message; }
  },
  onRelease(o, amt, type){
    if (!this.live()) return;
    return this.sendRelease({ orderId: o.id, kind: type === "balance_release" ? "balance" : "deposit", amount: amt, creatorId: o.creatorId });
  },
  /* A release that didn't reach Stripe is kept in DB.state.failedReleases and sent again on the next visit. The payments
     function sends each release with the idempotency key release:<order>:<kind>, so a retry can't pay twice. Stripe keeps
     that key for 24 hours, so older entries are not retried automatically: they stay listed for someone to check by hand. */
  async sendRelease(r){
    const q = (DB.state.failedReleases ||= []), same = x => x.orderId === r.orderId && x.kind === r.kind;
    try {
      await payApi({ action: "connect_release", orderId: r.orderId, kind: r.kind, amount: r.amount, creatorId: r.creatorId });
      if (q.some(same)){ DB.state.failedReleases = q.filter(x => !same(x)); DB.save(); }
      return true;
    } catch (e) {
      const old = q.find(same);
      if (old){ old.error = e.message; old.tries = (old.tries || 1) + 1; } else q.push({ ...r, error: e.message, at: now(), tries: 1 });
      DB.save(); toast("The release didn't reach Stripe. It will be tried again: " + e.message);
      return false;
    }
  },
  async retryReleases(){
    if (!this.live()) return;
    const fresh = Date.now() - 23 * 3600e3;
    for (const r of (DB.state.failedReleases || []).filter(x => Date.parse(x.at) > fresh)) await this.sendRelease(r);
  },
};

/* ---------- Rolvo Wallet (clients and creators) ----------
   Money an account keeps on Rolvo. A client adds funds and pays order forms from it; a creator's released payments land in
   theirs (minus the platform fee, FEES.commission) and can be withdrawn; either side can add funds. Signed in on the live site
   the balance comes from the database ledger (server/market.sql → Parts 5 and 6) and only the database can move money.
   Otherwise it is a demo ledger in this browser. mode: "demo" (pretend funds, labelled everywhere), "test" (Stripe test keys) or "live".
   Adding funds costs the payer the card processing fee at cost (FEES.card); Rolvo adds nothing to it. */
// the wallet functions are not in the database yet (market.sql Part 5 not run): fall back to the demo ledger in this browser
const walletSchemaMissing = e => !!e && ["PGRST202", "42883", "PGRST205", "42P01"].includes(e.code);
const WALLET_UNIT = 200;   // the price of one typical short film, used to say what a top-up buys
const Wallet = {
  data: null, local: true,
  /* A real account never sees pretend money: until card payments are connected its wallet is closed, not a demo. */
  closed(){ const u = DB.me(); return !!(LIVE.auth && u && u.cloudId) && (!LIVE.stripe || !!(this.data && this.data.mode === "off")); },
  off(){ this.local = false; return this.data = { mode: "off", balance: 0, withdrawable: 0, rows: [] }; },
  tag(mode){ return mode === "live" ? "" : mode === "test" ? "Test mode" : "Demo"; },
  buys(a){ const n = Math.floor(a / WALLET_UNIT); return n < 1 ? "" : money(a) + " covers " + n + " creator" + (n === 1 ? "" : "s") + " at " + money(WALLET_UNIT) + " each."; },
  rowsLocal(){ const u = DB.me(); return ((DB.state.cwallet ||= {})[u.id] ||= []); },
  /* What a ledger row is called in the activity list. */
  what(r){ return r.kind === "topup" ? (r.method === "demo" ? "Demo funds" : "Added funds") : r.kind === "refund" ? "Refund" : r.kind === "payout" ? "Withdrawal requested" : r.kind === "earning" ? "Earned · " + (r.note || "order") : (r.note || "Order"); },
  canOut(rows){ return Math.max(0, cents(rows.filter(r => r.kind === "earning" || r.kind === "payout").reduce((n, r) => n + r.amount, 0))); },
  async load(){
    const u = DB.me(); if (!u) return this.data = null;
    const sb = LIVE.auth && u.cloudId && Auth.client();
    if (sb){ const { data, error } = await sb.rpc("market_wallet");
      if (walletSchemaMissing(error) || (data && data.mode === "demo")) return this.off();
      if (!error){ this.local = false; return this.data = { mode: data.mode, balance: Number(data.balance), withdrawable: Number(data.withdrawable) || 0, rows: data.rows.map(r => ({ ...r, amount: Number(r.amount) })) }; }
      throw new Error(error.message); }
    const rows = this.rowsLocal(); this.local = true;
    return this.data = { mode: "demo", balance: cents(rows.reduce((n, r) => n + r.amount, 0)), withdrawable: this.canOut(rows), rows: rows.slice().reverse() };
  },
  /* Demo funds. Real top-ups go through topUpCard and are written to the ledger by the payments function, never from here. */
  async addDemo(amount){
    if (this.local){ this.rowsLocal().push({ amount, kind: "topup", method: "demo", note: "Demo funds", created_at: now() }); DB.save(); }
    else { const { error } = await Auth.client().rpc("market_wallet_topup_demo", { p_amount: amount }); if (error) throw new Error(error.message); }
    return this.load();
  },
  spendLocal(amount, note){ this.rowsLocal().push({ amount: -amount, kind: "order", method: "wallet", note, created_at: now() }); DB.save(); },
  /* The top-up sheet. want = an amount to suggest (e.g. what an order is short by); then(wallet) runs after funds arrive. */
  async sheet(then, want){
    let w; try { w = await this.load(); } catch (e) { return toast("Couldn't load your wallet. " + e.message); }
    if (!w) return openSignIn(() => this.sheet(then, want));
    if (this.closed()) return toast("Payments open soon.");
    const demo = w.mode === "demo", [lo, hi] = FEES.topup; let amount = want ? Math.max(lo, Math.ceil(want)) : 200;
    const custom = h("input", { class: "i", type: "number", min: String(lo), max: String(hi), step: "1", inputmode: "numeric", placeholder: "Other amount", "aria-label": "Other amount", oninput: () => { const v = Math.round(+custom.value); if (v > 0){ amount = v; draw(); } } });
    const chips = h("div", { class: "amts" }), buys = h("p", { class: "hint" }), btn = h("button", { class: "btn primary big", type: "button" }), slot = h("div");
    // real money: say what the card will be charged before the card form appears
    const cost = () => demo ? "" : "Your card is charged " + money(cents(amount + cardFee(amount))) + ": " + money(amount) + " plus " + money(cardFee(amount)) + " card processing, passed on at cost.";
    const draw = () => { chips.replaceChildren(...[50, 200, 500].map(a => h("button", { type: "button", "aria-pressed": String(amount === a), onclick: () => { amount = a; custom.value = ""; draw(); } }, money(a))));
      buys.textContent = cost() || (APP === "merchant" ? this.buys(amount) : ""); buys.hidden = !buys.textContent; slot.replaceChildren(); btn.onclick = start; btn.textContent = "Add " + money(amount) + (demo ? " demo funds" : ""); };
    const done = async () => { closeSheet(); toast(money(amount) + (demo ? " demo funds added." : " added to your wallet.")); if (then) then(this.data); else render(); };
    const start = async () => { if (!(amount >= lo && amount <= hi)) return toast("Add between " + money(lo) + " and " + money(hi) + "."); btn.disabled = true;
      try { if (demo){ await this.addDemo(amount); return done(); } await this.topUpCard(amount, slot, btn, done); }
      catch (e) { btn.disabled = false; toast(e.message); } };
    draw();
    openSheet([phead("Add funds", "Rolvo Wallet · " + money(w.balance) + (this.tag(w.mode) ? " · " + this.tag(w.mode).toLowerCase() : "")), chips, custom, buys,
      demo ? h("div", { class: "demo-pay" }, payIcon("card"), h("div", null, h("b", null, "Demo mode"), h("span", null, "Payments aren't connected yet. No card is charged and no real money is added; demo funds only show how the wallet works."))) : null,
      slot, btn]);
  },
  /* A creator asks for earnings to be sent out. The database checks the amount; the team sends it by hand for now. */
  async outSheet(then){
    let w; try { w = await this.load(); } catch (e) { return toast("Couldn't load your wallet. " + e.message); }
    const min = FEES.minPayout, max = w.withdrawable;
    const amount = h("input", { class: "i", type: "number", name: "amount", min: String(min), max: String(max), step: "0.01", value: String(max), required: true, inputmode: "decimal" });
    const f = h("form", { class: "form", onsubmit: async e => { e.preventDefault(); const a = cents(+amount.value), btn = f.querySelector("[type=submit]");
        if (!(a >= min && a <= max)) return toast("Withdraw between " + money(min) + " and " + money(max) + ".");
        btn.disabled = true;
        try { if (this.local){ this.rowsLocal().push({ amount: -a, kind: "payout", method: "manual", note: "Withdrawal requested", created_at: now() }); DB.save(); }
          else { const { error } = await Auth.client().rpc("market_payout_request", { p_amount: a }); if (error) throw new Error(walletSchemaMissing(error) ? "Withdrawals aren't switched on in the database yet." : error.message); }
          await this.load(); closeSheet(); toast(money(a) + " withdrawal requested."); if (then) then(this.data); else render(); }
        catch (err) { btn.disabled = false; toast(err.message); } } },
      field("Amount (USD)", amount, "up to " + money(max)),
      h("p", { class: "hint" }, w.mode === "demo" ? "Demo mode: nothing is sent." : "The Rolvo team sends it to you within 3 business days and emails you to confirm where."),
      h("button", { class: "btn primary big", type: "submit" }, "Request withdrawal"));
    openSheet([phead("Withdraw", "Earnings available · " + money(max)), f]);
  },
  /* The wallet as a block on a page: balance, Add funds, Withdraw (creators), activity. Draws into `box`. */
  panel(box, side){
    const draw = w => { const tag = this.tag(w.mode), out = side === "creator";
      if (w.mode === "off") return box.replaceChildren(h("div", { class: "wcard main" }, h("span", { class: "eyebrow" }, "Wallet"), h("b", { class: "wnum sm" }, "Payments open soon"),
        h("span", { class: "hint" }, out ? "Released payments will land here. Nothing is paid in or out yet." : "You can message creators and agree on an order now, and pay here once card payments are on.")));
      box.replaceChildren(...[
        h("div", { class: "wcard main" }, h("span", { class: "eyebrow" }, tag ? "Wallet · " + tag.toLowerCase() + " balance" : "Wallet"), h("b", { class: "wnum" }, money(w.balance)),
          h("div", { class: "row" }, this.closed() ? null : h("button", { class: "btn primary", onclick: () => this.sheet(draw) }, "Add funds"),
            out ? h("button", { class: "btn", disabled: w.withdrawable < FEES.minPayout, onclick: () => this.outSheet(draw) }, "Withdraw") : null),
          h("span", { class: "hint" }, (out ? "Released payments land here after the " + Math.round(FEES.commission * 100) + "% platform fee. Withdraw from " + money(FEES.minPayout) + ". " : "") + (w.mode === "demo" ? "Demo mode: payments aren't connected yet, so no real money is added or spent." : out ? "" : this.buys(1000)))),
        w.rows.length ? h("div", { class: "tbl" }, h("table", null, h("thead", null, h("tr", null, h("th", null, "When"), h("th", null, "What"), h("th", { style: { textAlign: "right" } }, "Amount"))),
          h("tbody", null, ...w.rows.map(r => h("tr", null, h("td", null, when(r.created_at)), h("td", null, this.what(r)), h("td", { class: "num" + (r.amount > 0 ? " ok" : "") }, (r.amount > 0 ? "+" : "−") + money(Math.abs(r.amount)))))))) : null].filter(Boolean)); };
    return this.load().then(w => { draw(w); return w; }, e => { box.replaceChildren(h("div", { class: "notice warn" }, h("b", null, "Couldn't load your wallet. "), e.message)); return null; });
  },
  /* Test / live: Stripe takes the card; the payments function credits the wallet when Stripe's webhook confirms it. */
  async topUpCard(amount, slot, btn, done){
    const before = this.data.balance; track("wallet_topup_started", { amount });
    await this.card({ action: "wallet_topup", amount }, slot, btn, async () => (await this.load()).balance > before, done);
  },
  /* Stripe's own card form in `slot`. `body` asks the payments function for a PaymentIntent; `arrived()` says whether the database has
     the money yet. The browser's word that a payment worked is never enough: only the webhook writes the ledger. */
  async card(body, slot, btn, arrived, done){
    if (!LIVE.stripe) throw new Error("Card payments aren't open yet.");
    await loadScript("https://js.stripe.com/v3/");
    const { clientSecret, amount } = await payApi(body), total = money(cents(amount + cardFee(amount)));
    const stripe = Stripe(CONFIG.stripePk), els = stripe.elements({ clientSecret, appearance: { theme: "stripe", variables: { colorPrimary: "#26251e", borderRadius: "6px" } } });
    const mount = h("div", { class: "stripe-el" }), err = h("p", { class: "hint warn", role: "alert" }); slot.replaceChildren(mount, err); els.create("payment", { layout: "tabs" }).mount(mount);
    btn.disabled = false; btn.textContent = "Pay " + total;
    btn.onclick = async () => { btn.disabled = true; err.textContent = "";
      const { error } = await stripe.confirmPayment({ elements: els, redirect: "if_required" });
      if (error){ err.textContent = error.message; btn.disabled = false; return; }
      btn.textContent = "Waiting for confirmation…";
      for (let i = 0; i < 20; i++){ await new Promise(r => setTimeout(r, 1500)); try { if (await arrived()) return done(); } catch {} }   // a dropped connection here is not a failed payment
      btn.textContent = "Paid"; err.textContent = "Your payment went through and is still being confirmed. Don't pay again: it will show here shortly."; };
  },
};
