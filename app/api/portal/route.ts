import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { cookieName, isAdmin, limit, hash, appOrigin } from "@/lib/server";
import { portalRpc } from "@/lib/portal-store";
import { listOrderEmails, selectedOrderEmail } from "@/lib/primitive-inbound";
import { extractDigitalCardLink } from "@/lib/order-link";
import { contactSchema } from "@/lib/portal-validation";
import {
  inspectOrder,
  prepareDelivery,
  resumeDelivery,
  submitDelivery,
  restartDelivery,
} from "@/lib/portal-browser";
export const runtime = "nodejs";
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("inspect"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("resume"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("restart"), id: z.uuid() }).strict(),
  z
    .object({
      action: z.literal("submit"),
      id: z.uuid(),
      approve: z.literal(true),
    })
    .strict(),
  z.object({ action: z.literal("contact") }).strict(),
  contactSchema.safeExtend({ action: z.literal("save_contact") }),
  z.object({ action: z.literal("admin") }).strict(),
  z.object({ action: z.literal("inbox") }).strict(),
  z.object({ action: z.literal("select_order"), emailId: z.uuid() }).strict(),
  z
    .object({
      action: z.literal("prepare"),
      reservationId: z.uuid(),
      orderId: z.uuid(),
    })
    .strict(),
]);
export async function POST(req: NextRequest) {
  const json = (value: unknown, status = 200) =>
    NextResponse.json(value, {
      status,
      headers: { "Cache-Control": "private, no-store" },
    });
  try {
    if (req.headers.get("origin") !== appOrigin())
      return json({ error: "Invalid request origin" }, 403);
    if (Number(req.headers.get("content-length") || 0) > 5000)
      return json({ error: "Request too large" }, 413);
    const text = await req.text();
    if (text.length > 5000) return json({ error: "Request too large" }, 413);
    const body = schema.parse(JSON.parse(text));
    if (
      [
        "admin",
        "inbox",
        "select_order",
        "prepare",
        "inspect",
        "resume",
        "restart",
        "submit",
      ].includes(body.action)
    ) {
      if (!(await isAdmin()))
        return json({ error: "Admin sign-in required" }, 401);
      if (process.env.VERCEL && body.action !== "admin") {
        return json(
          {
            error:
              "Gift card fulfillment runs on the organizer’s local admin dashboard. Customer reservations and delivery details are shared through Supabase.",
          },
          409,
        );
      }
      await limit("portal:admin", 80);
      if (body.action === "inbox") {
        await limit("portal:inbox", 10);
        return json({ emails: await listOrderEmails() });
      }
      if (body.action === "admin") return json(await portalRpc("", "admin"));
      if (body.action === "select_order") {
        const email = await selectedOrderEmail(body.emailId);
        const url = extractDigitalCardLink(email.body_html ?? "");
        const order = await portalRpc("", "select_order", {
          emailId: email.id,
          url,
        });
        return json({ id: order.id, status: order.status });
      }
      if (body.action === "inspect") return json(await inspectOrder(body.id));
      if (body.action === "prepare")
        return json(await prepareDelivery(body.reservationId, body.orderId));
      if (body.action === "resume") return json(await resumeDelivery(body.id));
      if (body.action === "restart")
        return json(await restartDelivery(body.id));
      if (body.action === "submit") return json(await submitDelivery(body.id));
    }
    const token = (await cookies()).get(cookieName)?.value;
    if (!token) return json({ error: "Start a Penny session first" }, 401);
    await limit("portal:customer:" + hash(token), 100);
    if (body.action === "contact")
      return json(await portalRpc(token, "contact"));
    if (body.action === "save_contact") {
      const { action, ...contact } = body;
      return json(await portalRpc(token, action, contact));
    }
    return json({ error: "Invalid request" }, 400);
  } catch (e) {
    if (e instanceof z.ZodError)
      return json(
        {
          error:
            "Enter your name, a valid email address, the same email again, and consent.",
        },
        400,
      );
    const message = e instanceof Error ? e.message : "";
    const safe =
      /^(Portal inspection stopped|Delivery preparation stopped|Only a paused|Prepared portal|Delivery is not ready|Portal security|Portal database setup|Unable to update portal|Complete simulated checkout|Delivery details are locked|Primitive inbox|Select a Costco|Expected one unambiguous|The selected email|Rate limit)/.test(
        message,
      );
    return json(
      {
        error: safe
          ? message
          : "Unable to complete this portal request. Private order data has not been exposed.",
      },
      message.startsWith("Rate limit") ? 429 : 400,
    );
  }
}
