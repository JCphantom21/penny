import "server-only";
import { z } from "zod";
function mailbox() {
  return z
    .email()
    .parse(
      process.env.PRIMITIVE_INBOX_EMAIL || process.env.PRIMITIVE_FROM_EMAIL,
    )
    .toLowerCase();
}
const metadata = z.object({
  id: z.uuid(),
  subject: z.string().nullish(),
  received_at: z.string().optional(),
  sender: z.string().optional(),
  recipient: z.string().optional(),
  status: z.string().optional(),
});
async function read(path: string) {
  if (!process.env.PRIMITIVE_API_KEY)
    throw Error("Primitive inbox credentials are missing.");
  const r = await fetch("https://api.primitive.dev/v1/" + path, {
    headers: { Authorization: `Bearer ${process.env.PRIMITIVE_API_KEY}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok)
    throw Error(
      "Primitive inbox could not be read. Check the server credentials and inbox access.",
    );
  const response = await r.json();
  if (!response.success) throw Error("Primitive inbox request failed.");
  return response.data;
}
export async function listOrderEmails() {
  const data = await read(
    "emails?" + new URLSearchParams({ recipient: mailbox(), limit: "20" }),
  );
  return z
    .array(metadata)
    .parse(data)
    .filter((e) => /costco|subway/i.test(e.subject ?? ""))
    .map((e) => ({
      id: e.id,
      subject: e.subject ?? "(no subject)",
      receivedAt: e.received_at ?? null,
      sender: e.sender ?? null,
    }));
}
export async function selectedOrderEmail(id: string) {
  z.uuid().parse(id);
  const data = await read("emails/" + encodeURIComponent(id));
  const email = metadata
    .extend({
      body_html: z.string().nullish(),
      body_text: z.string().nullish(),
    })
    .parse(data);
  if (
    email.recipient?.toLowerCase() !== mailbox() ||
    !/costco/i.test(email.subject ?? "") ||
    email.status === "rejected"
  )
    throw Error("Select a Costco order email from the authorized inbox.");
  return email;
}
