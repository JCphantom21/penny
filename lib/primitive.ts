import "server-only";
import { z } from "zod";
// This adapter is imported only by server-only fulfillment code. No client imports.
const resultSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      id: z.string().optional(),
      status: z.string().optional(),
      delivery_status: z.string().nullish(),
    })
    .optional(),
});
export type DeliveryResult = {
  providerId?: string;
  status: "pending" | "delivered" | "failed" | "unknown";
  providerStatus: string;
};
export function normalizeResult(data: unknown): DeliveryResult {
  const parsed = resultSchema.safeParse(data);
  if (!parsed.success || !parsed.data.success || !parsed.data.data)
    return { status: "unknown", providerStatus: "unrecognized_response" };
  if (!parsed.data.data.id)
    return { status: "unknown", providerStatus: "missing_message_id" };
  const d = parsed.data.data,
    status = d.delivery_status ?? d.status ?? "unknown";
  return {
    providerId: d.id,
    status:
      status === "delivered"
        ? "delivered"
        : [
              "bounced",
              "failed",
              "gate_denied",
              "agent_failed",
              "rejected",
              "canceled",
            ].includes(status)
          ? "failed"
          : d.id
            ? "pending"
            : "unknown",
    providerStatus: status,
  };
}
export function primitiveConfig() {
  const apiKey = process.env.PRIMITIVE_API_KEY;
  const from = z.email().safeParse(process.env.PRIMITIVE_FROM_EMAIL);
  if (!apiKey || !from.success)
    throw new Error(
      "Configure PRIMITIVE_API_KEY and PRIMITIVE_FROM_EMAIL on the server first.",
    );
  return { apiKey, from: from.data };
}
export async function sendPrimitive(
  to: string,
  subject: string,
  body: string,
  idempotencyKey: string,
  from?: string,
  transport: typeof fetch = fetch,
): Promise<DeliveryResult> {
  const config = primitiveConfig();
  try {
    const r = await transport("https://api.primitive.dev/v1/send-mail", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from: from ?? config.from,
        to,
        subject,
        body_text: body,
        wait: true,
        wait_timeout_ms: 10000,
      }),
      signal: AbortSignal.timeout(15000),
      redirect: "error",
      cache: "no-store",
    });
    if (!r.ok)
      return {
        status: [400, 401, 403, 422, 429].includes(r.status)
          ? "failed"
          : "unknown",
        providerStatus: `http_${r.status}`,
      };
    return normalizeResult(await r.json());
  } catch {
    return { status: "unknown", providerStatus: "transport_uncertain" };
  }
}
export async function checkPrimitive(id: string): Promise<DeliveryResult> {
  const { apiKey } = primitiveConfig();
  try {
    const r = await fetch(
      `https://api.primitive.dev/v1/sent-emails/${encodeURIComponent(id)}`,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10000),
        cache: "no-store",
        redirect: "error",
      },
    );
    if (!r.ok) return { status: "unknown", providerStatus: `http_${r.status}` };
    return normalizeResult(await r.json());
  } catch {
    return { status: "unknown", providerStatus: "status_unavailable" };
  }
}
export function fulfillmentBody(
  redemption: string,
  kind: "code" | "link",
  test = false,
) {
  return `Penny — ${test ? "email delivery test" : "your simulated Subway gift card"}\n\nThis is a hackathon demo. No payment was collected and this gift card has no monetary value.\n\n${kind === "link" ? "Demo redemption link" : "Demo gift card code"}: ${redemption}\n\n${test ? "This test confirms Penny can send email through Primitive." : "Your administrator assigned this demo gift card after your simulated checkout."}\n\n— Penny`;
}
