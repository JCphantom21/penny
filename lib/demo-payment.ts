// Public, deliberately nonfunctional demo credentials. No payment provider is used.
export const DEMO_CARD = {
  number: "0000 0000 0000 0000",
  expiry: "12/30",
  cvv: "000",
  name: "PENNY DEMO",
} as const;
export const DEMO_CARD_ONLY =
  "Use only the fake card displayed above. Real payment card details are not accepted or saved.";
export function containsNonDemoCard(message: string) {
  const numbers = message.match(/(?<!\d)(?:\d[\s-]*){12,18}\d(?!\d)/g) ?? [];
  return numbers.some(
    (number) => number.replace(/\D/g, "") !== "0000000000000000",
  );
}

type Message = { role: "user" | "assistant"; content: string };
const yes =
  /^(yes|yes please|yes, please|yep|yeah|sure|ok|okay|let['’]?s do it|pay|pay now)[.!]?$/i;
const stop = /^(no|no thanks|not now|cancel|stop|never mind|nevermind)[.!]?$/i;
const start =
  /^(i['’]?d like to pay|i want to pay|let['’]?s pay|pay|pay now|start checkout)[.!]?$/i;
export function paymentQuestions(priceCents: number) {
  const price = `$${(priceCents / 100).toFixed(2)}`;
  return [
    `Each card costs $16 plus a $2.40 service fee (15%)${priceCents === 1740 ? ", minus your $1 referral reward" : ""}. Your total is ${price}. Would you like to pay using the fake demo card? No real money will be charged.`,
    "Great. What’s the card number on the fake card above? Please use only that demo card.",
    "Got it. What’s the expiry date on the fake card? (MM/YY)",
    "Thanks. What’s the three-digit CVV on the fake card?",
    "And what’s the cardholder name on the fake card? We’ll ask for the actual recipient’s name separately.",
    `Ready to complete your simulated payment of ${price}? Reply yes to finish, or no to stop. No real money will be charged.`,
  ];
}
function validAnswer(step: number, answer: string) {
  const value = answer.trim();
  if (step === 0 || step === 5) return yes.test(value);
  if (step === 1)
    return (
      /^[0 -]+$/.test(value) &&
      value.replace(/[ -]/g, "") === "0000000000000000"
    );
  if (step === 2) return value === DEMO_CARD.expiry;
  if (step === 3) return value === DEMO_CARD.cvv;
  return value.toUpperCase() === DEMO_CARD.name;
}
// Replay server-stored prompts and answers; model arguments never authorize payment.
// Missing history or a changed price requires starting again, never skipping a step.
export function demoPaymentStep(
  history: Message[],
  current: string,
  priceCents: number,
): { reply?: string; ready: boolean } | null {
  const questions = paymentQuestions(priceCents);
  let step = -1;
  let expectingUser = false;
  for (const storedMessage of history) {
    // Preserve payment conversations started before the pricing-copy update.
    const legacyStart = `Your card is reserved for $${(priceCents / 100).toFixed(2)}. Would you like to pay using the fake demo card? No real money will be charged.`;
    const message =
      storedMessage.role === "assistant" &&
      storedMessage.content === legacyStart
        ? { ...storedMessage, content: questions[0] }
        : storedMessage;
    if (message.role === "assistant") {
      if (message.content === questions[0]) step = 0;
      if (step >= 0 && message.content === questions[step])
        expectingUser = true;
      else {
        step = -1;
        expectingUser = false;
      }
    } else if (expectingUser && step >= 0) {
      expectingUser = false;
      if (stop.test(message.content.trim())) step = -1;
      else if (validAnswer(step, message.content)) step++;
    } else step = -1;
  }
  if (step >= 0 && expectingUser) {
    if (stop.test(current.trim()))
      return {
        ready: false,
        reply:
          "No problem—we haven’t completed payment. Your reservation stays available until it expires. Say ‘I’d like to pay’ when you’re ready.",
      };
    if (validAnswer(step, current))
      return step === 5
        ? { ready: true }
        : { ready: false, reply: questions[step + 1] };
    return { ready: false, reply: questions[step] };
  }
  if (start.test(current.trim())) return { ready: false, reply: questions[0] };
  return null;
}
