import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeResult,
  sendPrimitive,
  fulfillmentBody,
} from "../lib/primitive";

test("Primitive delivery status distinguishes acceptance, bounce, pending and ambiguity", () => {
  assert.equal(
    normalizeResult({ success: true, data: { id: "send-1", status: "queued" } })
      .status,
    "pending",
  );
  assert.equal(
    normalizeResult({
      success: true,
      data: { id: "send-1", status: "queued", delivery_status: "delivered" },
    }).status,
    "delivered",
  );
  assert.equal(
    normalizeResult({
      success: true,
      data: { id: "send-1", delivery_status: "bounced" },
    }).status,
    "failed",
  );
  assert.equal(
    normalizeResult({
      success: true,
      data: { id: "send-1", status: "queued", delivery_status: null },
    }).status,
    "pending",
  );
  assert.equal(
    normalizeResult({
      success: false,
      error: { message: "private upstream error" },
    }).status,
    "unknown",
  );
  assert.equal(
    normalizeResult({ success: true, data: { status: "delivered" } }).status,
    "unknown",
  );
});
test("adapter uses one recipient, server credentials, immutable idempotency key and no redirects", async () => {
  process.env.PRIMITIVE_API_KEY = "test-only-not-a-real-key";
  process.env.PRIMITIVE_FROM_EMAIL = "penny@example.test";
  const requests: { url: unknown; init?: RequestInit }[] = [];
  const transport = (async (url, init) => {
    requests.push({ url, init });
    return new Response(
      JSON.stringify({
        success: true,
        data: { id: "send-1", delivery_status: "delivered" },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  const result = await sendPrimitive(
    "owner@example.test",
    "Demo",
    fulfillmentBody("DEMO-123", "code"),
    "penny-delivery-123",
    undefined,
    transport,
  );
  assert.equal(result.status, "delivered");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.primitive.dev/v1/send-mail");
  const init = requests[0].init!;
  const headers = init.headers as Record<string, string>;
  assert.equal(headers.Authorization, "Bearer test-only-not-a-real-key");
  assert.equal(headers["Idempotency-Key"], "penny-delivery-123");
  assert.equal(init.redirect, "error");
  const body = JSON.parse(init.body as string);
  assert.equal(body.to, "owner@example.test");
  assert.equal(body.cc, undefined);
  assert.equal(body.bcc, undefined);
  assert.match(body.body_text, /no monetary value/);
  assert.ok(!body.body_text.includes("test-only-not-a-real-key"));
});
test("timeouts never retry or falsely report delivery", async () => {
  let count = 0;
  const result = await sendPrimitive(
    "owner@example.test",
    "Demo",
    "Demo",
    "stable-key",
    undefined,
    (async () => {
      count++;
      throw Error("secret provider response");
    }) as typeof fetch,
  );
  assert.equal(count, 1);
  assert.equal(result.status, "unknown");
  assert.equal(result.providerStatus, "transport_uncertain");
});
test("provider rejection remains failure without exposing response content", async () => {
  const result = await sendPrimitive(
    "owner@example.test",
    "Demo",
    "Demo",
    "stable-key",
    undefined,
    (async () =>
      new Response("sensitive provider details", {
        status: 403,
      })) as typeof fetch,
  );
  assert.deepEqual(result, { status: "failed", providerStatus: "http_403" });
});
