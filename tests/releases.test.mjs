// pay.js → Payouts: a release that doesn't reach Stripe is kept and sent again, never dropped. payApi is stubbed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadStore } from "./helpers.mjs";

function withPayouts(answers){
  const s = loadStore("merchant"), calls = [];
  s.get(`var LIVE = { stripe: true }; var toast = () => {};`);
  s.get(readFileSync(new URL("../pay.js", import.meta.url), "utf8"));
  s.get("globalThis").answer = body => { calls.push(body); const a = answers.shift(); if (a instanceof Error) throw a; return a; };
  s.get(`payApi = async body => answer(body);`);
  return { ...s, Payouts: s.get("Payouts"), calls };
}

test("releases: a failed release is stored, retried, and cleared once it goes through", async () => {
  const { DB, Payouts, calls } = withPayouts([new Error("network down"), { id: "tr_1" }]);
  const o = { id: "ord_r", creatorId: "c_1" };
  assert.equal(await Payouts.onRelease(o, 300, "deposit_release"), false);
  assert.equal(DB.state.failedReleases.length, 1);
  assert.equal(DB.state.failedReleases[0].error, "network down");
  assert.deepEqual({ ...DB.state.failedReleases[0], at: undefined, error: undefined }, { orderId: "ord_r", kind: "deposit", amount: 300, creatorId: "c_1", at: undefined, error: undefined, tries: 1 });
  await Payouts.retryReleases();
  assert.equal(DB.state.failedReleases.length, 0, "cleared after it reached Stripe");
  assert.deepEqual(calls.map(c => c.action + ":" + c.orderId + ":" + c.kind), ["connect_release:ord_r:deposit", "connect_release:ord_r:deposit"], "the retry is the same release, so the server's idempotency key matches");
});

test("releases: a release failing again stays stored once, with a try count", async () => {
  const { DB, Payouts } = withPayouts([new Error("a"), new Error("b")]);
  await Payouts.onRelease({ id: "ord_s", creatorId: "c_2" }, 500, "balance_release");
  await Payouts.retryReleases();
  assert.equal(DB.state.failedReleases.length, 1);
  assert.equal(DB.state.failedReleases[0].kind, "balance");
  assert.equal(DB.state.failedReleases[0].tries, 2);
  assert.equal(DB.state.failedReleases[0].error, "b");
});

test("releases: entries older than Stripe's idempotency window are kept but not resent", async () => {
  const { DB, Payouts, calls } = withPayouts([{ id: "tr_x" }]);
  DB.state.failedReleases = [{ orderId: "ord_old", kind: "deposit", amount: 100, creatorId: "c_3", at: new Date(Date.now() - 30 * 3600e3).toISOString(), tries: 1 }];
  await Payouts.retryReleases();
  assert.equal(calls.length, 0);
  assert.equal(DB.state.failedReleases.length, 1);
});
