import "server-only";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import {
  randomBytes,
  createHash,
  timingSafeEqual,
  createHmac,
} from "node:crypto";
export const cookieName = "penny_session";
export async function rpc(
  token: string,
  action: string,
  payload: Record<string, unknown> = {},
) {
  const db = createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { data, error } = await db.rpc("penny_api", {
    gateway: process.env.PENNY_GATEWAY_KEY,
    token,
    action,
    payload,
  });
  if (error)
    throw new Error(
      error.message.includes("group is full")
        ? "This group is full. No cards remain."
        : error.message.includes("Session expired")
          ? "Session expired. Refresh to start again."
          : "Unable to complete this action. Please refresh and try again.",
    );
  return data;
}
export async function limit(key: string, max: number) {
  const data = await rpc("", "limit", { key, max });
  if (!data.allowed)
    throw new Error("Rate limit reached. Please try again next hour.");
}
export async function session(ref?: string) {
  const jar = await cookies();
  let token = jar.get(cookieName)?.value;
  if (!token) {
    token = randomBytes(32).toString("hex");
    await rpc(token, "session", { ref });
    jar.set(cookieName, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
  }
  return token;
}
export function hash(v: string) {
  return createHash("sha256").update(v).digest("hex");
}
export function equal(a: string, b: string) {
  return timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
}
export function adminCookie() {
  const expiry = Date.now() + 8 * 3600000;
  return `${expiry}.${createHmac("sha256", process.env.PENNY_ADMIN_PASSWORD!).update(String(expiry)).digest("hex")}`;
}
export async function isAdmin() {
  const v = (await cookies()).get("penny_admin")?.value ?? "";
  const [expiry, sig] = v.split(".");
  if (!expiry || !sig || Number(expiry) < Date.now()) return false;
  return equal(
    sig,
    createHmac("sha256", process.env.PENNY_ADMIN_PASSWORD!)
      .update(expiry)
      .digest("hex"),
  );
}

export function appOrigin() {
  if (process.env.APP_ORIGIN) return process.env.APP_ORIGIN;
  const host =
    process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  return host ? `https://${host}` : "http://127.0.0.1:3000";
}
