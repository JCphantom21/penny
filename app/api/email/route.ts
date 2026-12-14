import { NextResponse } from "next/server";
// Primitive is inbound-only. Keep the old endpoint closed so stale clients cannot send.
export async function POST() {
  return NextResponse.json(
    {
      error:
        "Primitive outbound email is disabled. Use Costco portal fulfillment.",
    },
    { status: 410, headers: { "Cache-Control": "private, no-store" } },
  );
}
