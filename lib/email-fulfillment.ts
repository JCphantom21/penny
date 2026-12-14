import "server-only";
import { createClient } from "@supabase/supabase-js";
import { randomInt, randomUUID } from "node:crypto";
import { hash, limit } from "./server";
import {
  sendPrimitive,
  checkPrimitive,
  primitiveConfig,
  fulfillmentBody,
} from "./primitive";
export async function emailRpc(
  token: string,
  action: string,
  payload: Record<string, unknown> = {},
) {
  const db = createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { data, error } = await db.rpc("penny_email_api", {
    gateway: process.env.PENNY_GATEWAY_KEY,
    token,
    action,
    payload,
  });
  if (error) {
    const allowed = [
      "Complete the administrator test email first",
      "A completed simulated checkout is required",
      "The customer must verify their email first",
      "Email delivery is waiting for the administrator test",
      "Complete simulated checkout before verifying email",
      "Email is locked to the fulfillment already started",
      "Wait one minute before requesting another code",
    ];
    throw new Error(
      allowed.find((m) => error.message.includes(m)) ??
        "Unable to update email fulfillment. Please try again.",
    );
  }
  return data;
}
export async function requestVerification(token: string, email: string) {
  primitiveConfig();
  await limit("email:global", 30);
  await limit("email:session:" + hash(token), 3);
  await limit("email:address:" + hash(email), 3);
  const code = String(randomInt(100000, 1000000));
  await emailRpc(token, "request_verification", {
    email,
    challengeHash: hash(token + email + code),
  });
  const result = await sendPrimitive(
    email,
    "Verify your email for Penny demo fulfillment",
    `Your Penny verification code is ${code}.\n\nEnter it in the same browser where you completed simulated checkout. It expires in 10 minutes.\n\nPenny only sends demo gift cards with no monetary value. If you did not request this code, ignore this email.`,
    "penny-verify-" + randomUUID(),
  );
  if (result.status === "failed")
    throw new Error(
      "Primitive could not send the verification email. Check the address and ask the administrator to check sender permissions.",
    );
  return { ok: true, status: result.status };
}
export async function deliver(
  claimAction: "claim" | "test_claim",
  payload: Record<string, unknown>,
) {
  const { from } = primitiveConfig();
  await limit("email:admin-send", 20);
  const claim = await emailRpc("", claimAction, { ...payload, sender: from });
  const job = claim.job;
  if (!claim.send)
    return {
      id: job.id,
      status: job.status,
      providerStatus: job.provider_status,
    };
  const result = await sendPrimitive(
    job.recipient,
    job.kind === "test"
      ? "Penny — demo email delivery test"
      : "Penny — your simulated Subway gift card",
    fulfillmentBody(job.redemption, job.redemption_kind, job.kind === "test"),
    "penny-delivery-" + job.id,
    job.sender,
  );
  // Persist provider outcome before presenting success. Ambiguous sends never auto-retry.
  await emailRpc("", "result", { id: job.id, ...result });
  return { id: job.id, ...result };
}
export async function refreshDelivery(id: string) {
  const job = await emailRpc("", "job", { id });
  if (job.status === "delivered") return { id, status: "delivered" };
  if (!job.provider_id)
    return {
      id,
      status: job.status,
      providerStatus:
        job.provider_status ??
        "Check Primitive before attempting another send.",
    };
  const result = await checkPrimitive(job.provider_id);
  // A transient status lookup failure must not erase the last known provider state.
  if (result.status !== "unknown")
    await emailRpc("", "result", { id, ...result });
  return { id, ...result };
}
