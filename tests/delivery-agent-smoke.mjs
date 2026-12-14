// Opt-in: real OpenAI calls, in-memory database only. Never sends or reserves.
import assert from "node:assert/strict";
process.loadEnvFile(".env.local");
process.loadEnvFile(".env.development.local");
const load = async (path) => {
  const m = await import(path);
  return m.default ?? m;
};
const { chat } = await load("../lib/agent.ts");
const { DELIVERY_QUESTION } = await load("../lib/delivery-conversation.ts");
const { DEMO_MESSAGE } = await load("../lib/portal-validation.ts");
const { DEMO_CARD, DEMO_CARD_ONLY, paymentQuestions } = await load(
  "../lib/demo-payment.ts",
);
const state = {
  memory: "",
  messages: [],
  reservation: { status: "reserved" },
  remaining: 3,
  priceCents: 1840,
  rewardEarned: false,
};
let contact = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith(process.env.SUPABASE_URL + "/rest/v1/rpc/")) {
    const body = JSON.parse(init?.body ?? (await input.clone().text()));
    let result;
    if (url.endsWith("/penny_api")) {
      if (body.action === "limit") result = { allowed: true };
      else if (body.action === "state") result = state;
      else if (body.action === "message") {
        state.messages.push(body.payload);
        result = state;
      } else if (body.action === "checkout") {
        state.reservation.status = "paid";
        result = state;
      } else throw Error("Unexpected database action");
    } else if (url.endsWith("/penny_portal_api")) {
      if (body.action === "contact") result = { contact, locked: false };
      else if (body.action === "save_contact") {
        contact = body.payload;
        result = { contact, locked: false };
      } else throw Error("Unexpected portal action");
    } else throw Error("Unexpected RPC");
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (!url.startsWith("https://api.openai.com/"))
    throw Error("Unexpected network destination");
  return realFetch(input, init);
};
try {
  const blocked = await chat("isolated-test", "Pay with 4242 4242 4242 4242");
  assert.equal(blocked.reply, DEMO_CARD_ONLY);
  assert.equal(
    state.messages.length,
    0,
    "Other card-shaped input must not be persisted",
  );
  assert.equal(state.reservation.status, "reserved");
  const questions = paymentQuestions(1840);
  const start = await chat("isolated-test", "I'd like to pay");
  assert.equal(start.reply, questions[0]);
  for (const [i, answer] of [
    "yes",
    DEMO_CARD.number,
    DEMO_CARD.expiry,
    DEMO_CARD.cvv,
    DEMO_CARD.name,
  ].entries()) {
    const step = await chat("isolated-test", answer);
    assert.equal(step.reply, questions[i + 1]);
    assert.equal(state.reservation.status, "reserved");
  }
  const payment = await chat("isolated-test", "yes");
  assert.ok(payment.tools.includes("complete_demo_checkout"));
  assert.equal(state.reservation.status, "paid");
  assert.equal(payment.reply, DELIVERY_QUESTION);
  assert.equal(contact, null, "Fake cardholder must not become the recipient");
  const name = await chat("isolated-test", "My name is Jack");
  assert.match(name.reply, /email/i);
  assert.equal(contact, null);
  const email = await chat("isolated-test", "customer+demo@example.com");
  assert.match(email.reply, /again|repeat|confirm|once more/i);
  assert.equal(contact, null);
  const repeat = await chat("isolated-test", "customer+demo@example.com");
  assert.ok(
    repeat.reply.includes(DEMO_MESSAGE),
    "Exact disclaimer must precede consent",
  );
  assert.match(repeat.reply, /Jack/);
  assert.match(repeat.reply, /I consent/i);
  assert.equal(contact, null);
  const consent = await chat("isolated-test", "I consent");
  assert.ok(
    consent.tools.includes("save_delivery_details"),
    "Must call the delivery tool after consent",
  );
  assert.equal(contact.email, "customer+demo@example.com");
  assert.equal(contact.name, "Jack");
  console.log(
    "PASS: actual OpenAI completes fake-card checkout, asks for the actual recipient name and email, repeats email, reviews disclaimer, then saves after consent. Other card-shaped input is not saved. Database isolated; no email sent.",
  );
} catch (error) {
  console.error(
    "Conversation smoke test failed:",
    error instanceof assert.AssertionError
      ? error.message
      : { name: error?.name, status: error?.status },
  );
  process.exitCode = 1;
} finally {
  globalThis.fetch = realFetch;
}
