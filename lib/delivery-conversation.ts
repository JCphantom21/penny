import { contactSchema, DEMO_MESSAGE } from "./portal-validation";

export const DELIVERY_QUESTION =
  "Your simulated checkout is complete—no money was charged. What’s the actual recipient’s name for the demo gift card?";

type Message = { role: "user" | "assistant"; content: string };

// Model arguments alone are not evidence of confirmation or consent.
export function confirmedDeliveryContact(
  args: unknown,
  history: Message[],
  current: string,
) {
  const contact = contactSchema.parse(args);
  const users = history.filter((m) => m.role === "user");
  const emailPattern = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
  const emailReplies = users.filter((m) =>
    (m.content.match(emailPattern) ?? []).some(
      (email) => email.toLowerCase() === contact.email,
    ),
  );
  const review = history.at(-1);
  if (
    emailReplies.length < 2 ||
    !users.some((m) =>
      m.content.toLowerCase().includes(contact.name.toLowerCase()),
    ) ||
    !/^i consent[.!]?$/i.test(current.trim()) ||
    review?.role !== "assistant" ||
    !review.content.includes(contact.name) ||
    !review.content.toLowerCase().includes(contact.email) ||
    !review.content.includes(DEMO_MESSAGE)
  )
    throw Error(
      "Ask for the customer's name and two separate email replies, show their name, email and exact disclaimer, then ask them to reply I consent.",
    );
  return contact;
}
