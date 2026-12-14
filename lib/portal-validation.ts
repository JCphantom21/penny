import { z } from "zod";
export const recipientEmailSchema = z
  .string()
  .trim()
  .pipe(z.email().max(254))
  .transform((s) => s.toLowerCase());
export const DEMO_MESSAGE =
  "Penny hackathon demo. This gift card has previously been redeemed and has $0 remaining balance. No real payment was collected.";
export const contactSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((s) => !/[\x00-\x1f\x7f]/.test(s)),
    email: recipientEmailSchema,
    emailConfirmation: recipientEmailSchema,
    consent: z.literal(true),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.email !== v.emailConfirmation)
      ctx.addIssue({
        code: "custom",
        path: ["emailConfirmation"],
        message: "Email addresses must match",
      });
  });
export function deliveryDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part("month")}/${part("day")}/${part("year")}`;
}
