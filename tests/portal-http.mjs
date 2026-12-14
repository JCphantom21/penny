import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
process.loadEnvFile(".env.development.local");
const origin = process.env.APP_ORIGIN || "http://127.0.0.1:3000";
let cookie = "";
async function post(path, body, options = {}) {
  const r = await fetch(origin + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: options.origin ?? origin,
      ...(options.admin ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
  return { r, body: await r.json() };
}
assert.equal((await post("/api/portal", { action: "admin" })).r.status, 401);
assert.equal((await post("/api/portal", { action: "admin" }, { origin: "https://invalid.example" })).r.status, 403);
assert.equal((await post("/api/portal", { action: "contact" })).r.status, 401);
assert.equal((await post("/api/email", { action: "send" })).r.status, 410);
const login = await post("/api/penny", { action: "login", password: process.env.PENNY_ADMIN_PASSWORD });
assert.equal(login.r.status, 200);
cookie = login.r.headers.getSetCookie().map(s => s.split(";")[0]).join("; ");
const state = await post("/api/portal", { action: "admin" }, { admin: true });
assert.equal(state.r.status, 200);
assert.match(state.r.headers.get("cache-control"), /no-store/);
assert.doesNotMatch(JSON.stringify(state.body), /session_id|private_url|approval_hash|evidence_hash|memberedelivery\.com/);
const job = state.body.deliveries.find(d => d.status === "awaiting_approval");
assert.ok(job, "This check requires an already prepared demo delivery");
assert.equal((await post("/api/portal", { action: "submit", id: job.id, approve: false }, { admin: true })).r.status, 400);
assert.equal((await post("/api/portal", { action: "prepare", reservationId: job.reservation_id, orderId: job.order_id }, { admin: true })).r.status, 400);
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
const noGateway = await db.rpc("penny_portal_api", { gateway: "invalid", token: "", action: "admin", payload: {} });
assert.ok(noGateway.error);
const invalidApproval = await db.rpc("penny_portal_api", {
  gateway: process.env.PENNY_GATEWAY_KEY, token: "", action: "approve",
  payload: { id: job.id, approvalHash: "invalid-test-approval" },
});
assert.ok(invalidApproval.error);
const after = await post("/api/portal", { action: "admin" }, { admin: true });
assert.equal(after.body.deliveries.find(d => d.id === job.id).status, "awaiting_approval");
console.log("PASS: admin authentication, origin checks, private data filtering, outbound disabled, duplicate preparation, gateway authentication, invalid approval. No send performed.");
