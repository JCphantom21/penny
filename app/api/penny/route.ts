import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import {
  session,
  rpc,
  limit,
  hash,
  equal,
  isAdmin,
  adminCookie,
  appOrigin,
} from "@/lib/server";
import { chat } from "@/lib/agent";
import { paymentQuestions } from "@/lib/demo-payment";
export const runtime = "nodejs";
export const maxDuration = 120;
export async function POST(req: NextRequest) {
  try {
    const origin = req.headers.get("origin");
    if (origin !== appOrigin())
      return NextResponse.json(
        { error: "Invalid request origin" },
        { status: 403 },
      );
    if (Number(req.headers.get("content-length") || 0) > 10000)
      return NextResponse.json({ error: "Request too large" }, { status: 413 });
    const raw = await req.text();
    if (raw.length > 10000)
      return NextResponse.json({ error: "Request too large" }, { status: 413 });
    const body = z
      .object({
        action: z.enum([
          "state",
          "chat",
          "reserve",
          "cancel",
          "checkout",
          "login",
          "logout",
          "admin",
          "fulfill",
          "inventory",
        ]),
        message: z.string().max(2000).optional(),
        password: z.string().max(200).optional(),
        ref: z.string().max(40).optional(),
        id: z
          .union([z.string().uuid(), z.number().int().min(1).max(5)])
          .optional(),
        enabled: z.boolean().optional(),
      })
      .strict()
      .parse(JSON.parse(raw));
    // Local-first: no untrusted forwarded IP is used to bypass the global budget.
    await limit("requests:global", 1500);
    if (body.action === "login") {
      await limit("admin:login", 10);
      if (
        !process.env.PENNY_ADMIN_PASSWORD ||
        !equal(body.password || "", process.env.PENNY_ADMIN_PASSWORD)
      )
        return NextResponse.json(
          { error: "Incorrect admin password" },
          { status: 401 },
        );
      (await cookies()).set("penny_admin", adminCookie(), {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "strict",
        path: "/",
        maxAge: 28800,
      });
      return NextResponse.json({ ok: true });
    }
    if (["admin", "fulfill", "inventory", "logout"].includes(body.action)) {
      if (!(await isAdmin()))
        return NextResponse.json(
          { error: "Admin sign-in required" },
          { status: 401 },
        );
      if (body.action === "logout") {
        (await cookies()).delete("penny_admin");
        return NextResponse.json({ ok: true });
      }
      return NextResponse.json(
        await rpc("", body.action, { id: body.id, enabled: body.enabled }),
      );
    }
    const token = await session(body.ref);
    await limit("requests:" + hash(token), 250);
    if (body.action === "chat") {
      if (!body.message?.trim())
        return NextResponse.json({ error: "Enter a message" }, { status: 400 });
      return NextResponse.json(await chat(token, body.message.trim()));
    }
    if (body.action === "checkout") {
      return NextResponse.json(
        {
          error:
            "Complete simulated checkout in chat using the displayed fake card.",
        },
        { status: 400 },
      );
    }
    const state = await rpc(token, body.action);
    if (body.action === "reserve" && state.reservation?.status === "reserved") {
      return NextResponse.json(
        await rpc(token, "message", {
          role: "assistant",
          content: paymentQuestions(state.priceCents)[0],
        }),
      );
    }
    return NextResponse.json(state);
  } catch (e) {
    if (e && typeof e === "object" && "status" in e)
      console.error("Penny upstream failure", {
        status: e.status,
        code: "code" in e ? e.code : undefined,
        param: "param" in e ? e.param : undefined,
      });
    const known =
      e instanceof Error &&
      /Rate limit|Unable to complete|Session expired|group is full/.test(
        e.message,
      );
    return NextResponse.json(
      {
        error: known
          ? e.message
          : "Penny couldn’t complete that request. Please try again.",
      },
      { status: known && e.message.startsWith("Rate limit") ? 429 : 400 },
    );
  }
}
