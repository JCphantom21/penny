# Penny

A hackathon demo of a personal AI savings assistant. Checkout and refunds are simulated. Optional Costco portal fulfillment uses previously redeemed cards with $0 remaining balance. No real payment processor, Photon, or Stripe is connected.

## For judges

Open the [live Penny demo](https://penny-iota-blond.vercel.app). It works on phones and laptops without installation or API keys. Reserve a card, follow the fake-card payment conversation, then enter the actual recipient’s name, email twice and consent. No real payment is collected; delivered demonstration cards have $0 remaining balance. Email sending requires organizer approval and the organizer’s local fulfillment server. The customer site remains available when that laptop is offline, but fulfillment waits.

A GitHub clone is source code, not a standalone configured service. To run your own instance, use your own OpenAI key and Supabase project, apply the schema and fulfillment migrations, and provision a gateway verifier matching your private gateway key. Never distribute the organizer’s credentials. The same browser must be used to return to a reservation; accounts do not sync across devices.

## Run locally

```sh
npm install
npm run dev
```

Open http://127.0.0.1:3000 (use this exact origin). Admin: http://127.0.0.1:3000/admin. Sign in with `PENNY_ADMIN_PASSWORD` in `.env.development.local`. The generated password is intentionally not printed in logs or documentation. Your original `.env.local` contains the OpenAI key and has not been modified. Additional server-only configuration lives in `.env.development.local`, with file mode 0600. All `.env*` files except the empty example are excluded from Git.

The organizer’s Supabase schema is already installed through the connected plugin. `db/schema.sql` documents the schema; it is not an idempotent reset script. The gateway's SHA-256 verifier is provisioned separately in `penny.config`, never embedded in client code.

## Demo flow

1. Tell Penny your shopping preferences. It uses real OpenAI Responses API function calls to read live supply, remember preferences, reserve, or cancel.
2. Reserve a card. A hold expires after 15 minutes; the next database operation releases expired holds.
3. Share your referral link with a new customer in a separate browser profile. Attribution is fixed when the new session is created.
4. When the invited customer confirms simulated checkout, the referrer earns one $1 reward. A pending reservation becomes $17.40; an already paid $18.40 reservation receives a simulated $1 refund. Further referrals give no additional discount.
5. Use the clearly labeled fake payment card at the top: `0000 0000 0000 0000`, expiry `12/30`, CVV `000`, cardholder `PENNY DEMO`. After reserving, Penny asks whether you want to pay. Reply yes, then answer each question separately: card number, expiry, CVV and cardholder name. Confirm the displayed amount with a final yes. **Start payment chat** / **Pay in chat** also starts this guided flow. The server validates the stored conversation before OpenAI's `complete_demo_checkout` tool can complete simulated checkout. No real charge or payment provider is involved. Other card-number-shaped input is rejected before persistence or OpenAI processing. After checkout, Penny separately asks for the actual recipient name and email.
6. Sign in to Admin, review the queue, and deliver a paid card. Only the owning customer's My savings screen can retrieve that demo code.

Five $20 cards cost $80 wholesale: $16 acquisition per card plus a 15% ($2.40) fee = $18.40. With one earned referral reward, effective price is $17.40. Supply is polled every 12 seconds; the database is authoritative at reservation time. Admin can disable or re-enable unassigned demo inventory.

## Security and limits

- Random 256-bit customer bearer sessions in HttpOnly, SameSite=Lax cookies, expiring after 30 days. Secure cookies in production. Only token hashes are stored in Supabase.
- Customer identity comes exclusively from the session cookie, never an arbitrary customer ID or model argument. Private delivery is selected by the session's customer ID.
- All application tables are in a non-exposed `penny` schema, with RLS enabled and no browser table privileges. No anonymous table policies are intentional (deny all).
- The narrowly scoped `public.penny_api` SECURITY DEFINER RPC checks a 256-bit server-only gateway secret before any action. Its fixed empty search path and qualified names prevent search-path substitution. Only its SHA-256 verifier is stored in the database. Never expose this gateway key: it has privileged access to Penny's data. Supabase's advisor flags the callable definer by design; the gateway check is the authorization boundary. The existing platform `rls_auto_enable` function has separate pre-existing advisory warnings and was not changed.
- Signed, eight-hour HttpOnly admin cookies; constant-time password comparison; 10 login attempts/hour globally. Every admin action checks the cookie on the server.
- Exact configured Origin checking, request validation, 10 KB input limit, 2,000-character chat input limit. Prices and reward caps cannot be supplied by clients.
- PostgreSQL transaction advisory lock plus unique card/customer constraints prevent overselling, double reservations, repeated rewards, and duplicate checkout. Current scale is deliberately five cards.
- Database-backed limits: 15 AI messages per session/hour, 100 globally/hour; at most three model requests with 450 output tokens each per chat. Context is bounded to the last 20 messages. Retries disabled; 25-second request timeout. These are rate limits, not a guaranteed dollar spending cap; also set an OpenAI project budget.
- A customer is a browser session in this demo. Clearing cookies loses access; there is no email recovery or cross-device account. Separate browser profiles can impersonate separate demo customers. Real-money referral abuse prevention and verified accounts are future work.

## Verification

```sh
npm run typecheck
npm run build
npm test
node tests/http-check.mjs
```

The integration test uses the configured live **demo** Supabase inventory and requires five free cards. It creates seven test customers and leaves three paid test reservations, printing their referral codes for targeted cleanup through the Supabase plugin. Do not run it on real customer inventory. The HTTP check expects the dev server and makes real, small OpenAI calls. It checks CSRF, cookie flags, admin access, actual tool calls, and persistent memory. No credentials are logged.

For a production-mode local run, provide the additional variables using `.env.production.local` or the process environment; Next.js intentionally does not load `.env.development.local` for production. Set `APP_ORIGIN` to the exact deployed HTTPS origin only after approving deployment. The public customer demo uses Vercel; Notte fulfillment remains on the organizer’s local server.

## Costco portal fulfillment (local only)

Primitive is used only to read the authorized forwarded order email. `/api/email` returns 410; Primitive outbound sending is disabled. Credentials remain in `.env.development.local`: `PRIMITIVE_API_KEY`, `NOTTE_API_KEY`, and the existing Notte connection settings. Set `COSTCO_PURCHASER_EMAIL` and `PRIMITIVE_INBOX_EMAIL` (or the existing `PRIMITIVE_FROM_EMAIL`) in the local environment. The server runs the installed Notte CLI at `~/.local/bin/notte` (override with `NOTTE_CLI_PATH`). The hosted API blocks fulfillment actions; perform them from the local admin dashboard against the shared Supabase database.

After simulated checkout, Penny starts a conversation asking for the customer's name, then email, then a second email reply. It shows the recipient and exact $0-balance disclaimer and asks for an explicit `I consent` reply. Its OpenAI `save_delivery_details` tool validates these replies on the server before saving to the existing contact record; model arguments alone cannot supply confirmation or consent. The existing form remains available as a fallback. Any valid customer email address is accepted, including addresses outside the original test mailbox. Penny must ask for the address instead of assuming it. Matching confirmation and consent remain required. Repeating the address confirms spelling, not mailbox ownership; mailbox ownership verification is not implemented.

In the existing admin dashboard, load the inbox, select the authorized Costco email, and inspect the order. Notte enters the original purchaser email and verifies five individual Subway $20 cards. These explicitly reusable, redeemed $0-balance cards can have a previous recipient. Preparation verifies card identity and overwrites all six form fields with the new recipient's confirmed details. Private order URLs and browser session IDs are never returned to the client.

**Prepare Delivery** uses the card assigned by the reservation, fills all six portal fields, and stops before Send/Resend. Review the recipient, date, sender, and exact disclaimer, then explicitly approve in the dashboard. Only that separate action can submit. Notte tries one visible, unchecked human-verification checkbox per operation. Puzzles, unresolved checks and prohibited automated access stop the workflow; automatic CAPTCHA solving is disabled. Sessions expire after at most 15 minutes. Use **Prepare again with a fresh session** for an unsent expired form; it clears old approval and requires a fresh review. Submitted and uncertain jobs cannot be restarted.

`db/portal-fulfillment.sql`, `db/portal-any-email.sql`, and `db/demo-rounds.sql` document the database changes in order. Unique reservation/card constraints within each round, serialized database claims, recipient snapshots, and a hash of the prepared form guard against duplicate or changed submissions. Only a new card-specific provider confirmation records successful fulfillment. If resending to the same recipient on the same date produces identical confirmation text, the outcome remains `uncertain` rather than assuming success. A successful submission does not prove inbox receipt.

After **five provider-confirmed submissions**, the database atomically opens the next round with five available slots using the same selected order and five cards. Existing chats, recipients, reservations and delivery results remain recorded by round. The admin panel lists past delivery history, while customers see the current round and must complete checkout and supply fresh details and consent. Four confirmations, wallet-only fulfillment, failed preparation, or uncertain submission do not advance the round. Restarting the server does not reset a round. Customer sessions and spending rate limits remain in place across rounds.

Portal checks, without OpenAI calls or sending email:

```sh
npm run test:portal
node tests/portal-http.mjs
```

The HTTP check requires the local dev server and an existing prepared demo delivery. It reads admin state and verifies rejection of duplicate preparation and invalid approval; it does not send, reserve, or check out another card. The older general integration tests above consume demo inventory and should not be run while a delivery is pending.

`tests/demo-rounds.sql` verifies the real database RPCs inside a rolled-back transaction: five-card capacity, fresh contacts, automatic rollover, preserved history, duplicate approvals, and uncertain-result locks. Run it through the Supabase plugin as a test, not as a migration. It does not open Notte or send email.

The Supabase advisor reports the intentionally gateway-protected public RPCs as [callable SECURITY DEFINER functions](https://supabase.com/docs/guides/database/database-linter?lint=0028_anon_security_definer_function_executable); access to all actions requires the server gateway secret. Existing `rls_auto_enable` warnings are unchanged. The public customer demo uses Vercel; Notte fulfillment remains on the organizer’s local server.
