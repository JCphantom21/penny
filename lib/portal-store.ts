import "server-only";
import { createClient } from "@supabase/supabase-js";
export async function portalRpc(
  token: string,
  action: string,
  payload: Record<string, unknown> = {},
) {
  const db = createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { data, error } = await db.rpc("penny_portal_api", {
    gateway: process.env.PENNY_GATEWAY_KEY,
    token,
    action,
    payload,
  });
  if (error) {
    if (error.code === "PGRST202")
      throw Error(
        "Portal database setup is pending. Existing checkout remains available.",
      );
    const safe = [
      "Only an unsubmitted preparation can be restarted",
      "Complete simulated checkout before saving delivery details",
      "Delivery details are locked after preparation starts",
      "A paid, unfulfilled reservation is required",
      "The customer must save their name, matching email and consent first",
      "Another delivery already exists for this reservation",
      "This reservation already has a delivery; inspect its status instead",
      "Inspect and verify the five cards first",
      "This order is already being inspected",
      "Delivery is not ready, was already approved, or needs preparation for today",
    ];
    throw Error(
      safe.find((m) => error.message.includes(m)) ??
        "Unable to update portal fulfillment. No automatic retry was attempted.",
    );
  }
  return data;
}
