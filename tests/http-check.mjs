import assert from "node:assert/strict";
process.loadEnvFile(".env.development.local");
const origin = "http://127.0.0.1:3000";
let cookie = "";
async function api(action, extra = {}, useCookie = true) {
  const r = await fetch(origin + "/api/penny", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      ...(useCookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({ action, ...extra }),
  });
  const set = r.headers.getSetCookie();
  if (set.length) cookie = set.map((s) => s.split(";")[0]).join("; ");
  return { status: r.status, headers: r.headers, data: await r.json() };
}
assert.equal((await api("admin")).status, 401);
const csrf = await fetch(origin + "/api/penny", {
  method: "POST",
  headers: {
    Origin: "https://evil.invalid",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ action: "state" }),
});
assert.equal(csrf.status, 403);
const s = await api("state");
assert.equal(s.status, 200);
assert.match(s.headers.get("set-cookie"), /HttpOnly/i);
assert.match(s.headers.get("set-cookie"), /SameSite=lax/i);
assert.equal((await api("state", { price: 1 })).status, 400);
const customerCookie = cookie;
const ai = await api("chat", {
  message:
    "Use your get_savings tool to check the current supply and my exact price.",
});
assert.equal(ai.status, 200);
assert.ok(ai.data.tools.includes("get_savings"));
console.log("Verified actual OpenAI tool calling:", ai.data.tools);
console.log("AI response:", ai.data.reply);
const memory = await api("chat", {
  message: "Please remember that I like vegetarian Subway lunches.",
});
assert.equal(memory.status, 200);
assert.ok(memory.data.tools.includes("remember_preferences"));
assert.match((await api("state")).data.memory, /vegetarian/i);
assert.equal(
  (await api("login", { password: process.env.PENNY_ADMIN_PASSWORD })).status,
  200,
);
assert.equal((await api("admin")).status, 200);
assert.equal((await api("logout")).status, 200);
assert.equal((await api("admin")).status, 401);
cookie = customerCookie;
console.log(
  "HTTP security, admin sessions, persistent memory passed. Test referral:",
  s.data.referralCode,
);
