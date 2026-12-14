import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
process.loadEnvFile(".env.development.local");
const url = process.env.SUPABASE_URL + "/rest/v1/rpc/penny_api";
const tokens = Array.from({ length: 7 }, () => randomBytes(32).toString("hex"));
async function db(
  token: string,
  action: string,
  payload: Record<string, unknown> = {},
  gateway = process.env.PENNY_GATEWAY_KEY,
) {
  const r = await fetch(url, {
    method: "POST",
    headers: {
      apikey: process.env.SUPABASE_PUBLISHABLE_KEY!,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ gateway, token, action, payload }),
  });
  const data = await r.json();
  return { ok: r.ok, data };
}
test("database: atomic capacity, ownership, referral cap, idempotency and delivery", async () => {
  const initial = await db(tokens[0], "session");
  assert.equal(initial.ok, true);
  assert.equal(initial.data.remaining, 5);
  assert.equal(
    (await db(tokens[1], "session", { ref: initial.data.referralCode })).ok,
    true,
  );
  assert.equal(
    (await db(tokens[2], "session", { ref: initial.data.referralCode })).ok,
    true,
  );
  for (const t of tokens.slice(3))
    assert.equal((await db(t, "session")).ok, true);
  const results = await Promise.all(tokens.map((t) => db(t, "reserve")));
  assert.equal(results.filter((r) => r.ok).length, 5);
  const winners = tokens.filter((_, i) => results[i].ok);
  const owner = winners[0];
  const own = (await db(owner, "state")).data;
  assert.equal(
    (await db(owner, "reserve")).data.reservation.id,
    own.reservation.id,
  );
  assert.equal((await db(tokens[0], "state", {}, "wrong-gateway")).ok, false);
  assert.equal((await db(randomBytes(32).toString("hex"), "state")).ok, false);
  // Release concurrent-test holds, then exercise a deterministic referral flow.
  for (const t of winners) assert.equal((await db(t, "cancel")).ok, true);
  for (const t of tokens.slice(0, 3))
    assert.equal((await db(t, "reserve")).ok, true);
  assert.equal((await db(tokens[1], "checkout")).ok, true);
  let referrer = (await db(tokens[0], "state")).data;
  assert.equal(referrer.priceCents, 1740);
  assert.equal(referrer.reservation.price_cents, 1740);
  assert.equal((await db(tokens[2], "checkout")).ok, true);
  referrer = (await db(tokens[0], "state")).data;
  assert.equal(referrer.priceCents, 1740);
  assert.equal((await db(tokens[0], "checkout")).ok, true);
  assert.equal((await db(tokens[0], "checkout")).ok, true);
  assert.equal((await db(tokens[0], "state")).data.giftCard, null);
  assert.equal(
    (await db("", "fulfill", { id: referrer.reservation.id })).ok,
    true,
  );
  const delivered = (await db(tokens[0], "state")).data;
  assert.match(delivered.giftCard, /^DEMO-SUBWAY-/);
  assert.equal((await db(tokens[1], "state")).data.giftCard, null);
  const capped = await db("", "limit", { key: "test:" + tokens[0], max: 1 });
  assert.equal(capped.data.allowed, true);
  assert.equal(
    (await db("", "limit", { key: "test:" + tokens[0], max: 1 })).data.allowed,
    false,
  );
  const direct = await fetch(process.env.SUPABASE_URL + "/rest/v1/customers", {
    headers: { apikey: process.env.SUPABASE_PUBLISHABLE_KEY! },
  });
  assert.equal(direct.ok, false);
  // Test identities are recognizable for cleanup through the connected database plugin.
  console.log(
    "Integration assertions passed; test customer IDs:",
    (
      await Promise.all(
        tokens.map(async (t) => (await db(t, "state")).data.referralCode),
      )
    ).join(","),
  );
});
