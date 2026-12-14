import "server-only";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  notte,
  observe,
  startPrivateSession,
  stopSession,
} from "./notte-server";
import { portalRpc } from "./portal-store";
import {
  securityCheckboxTarget,
  deliveryConfirmation,
} from "./portal-security";
import {
  DEMO_MESSAGE,
  deliveryDate,
  recipientEmailSchema,
} from "./portal-validation";
type Observation = {
  space?: { description?: string };
  metadata?: { url?: string };
  element_states?: Record<string, { value?: string }>;
};
type Order = { id: string; private_url: string; session_id: string | null };
type Job = {
  id: string;
  order_id: string;
  slot: number;
  session_id: string | null;
  private_url: string;
  recipient_name: string;
  recipient_email: string;
  status: string;
  approval_hash: string | null;
  selector: string;
  demo_reuse: boolean;
  previous_confirmation_hash: string | null;
};
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const allowedHosts = new Set([
  "link.memberedelivery.com",
  "www.memberedelivery.com",
  "memberedelivery.com",
]);
function safeUrl(value: string) {
  const u = new URL(value);
  if (
    u.protocol !== "https:" ||
    !allowedHosts.has(u.hostname) ||
    u.username ||
    u.password ||
    u.port
  )
    throw Error("Portal navigation stopped at an unexpected destination.");
  return value;
}
function guard(o: Observation) {
  const text = o.space?.description ?? "";
  if (o.metadata?.url) safeUrl(o.metadata.url);
  if (
    /automated access.{0,60}(prohibited|not permitted|not allowed)|automation.{0,50}prohibited|access denied|bot activity.{0,30}blocked/i.test(
      text,
    )
  )
    return "blocked";
  if (
    /additional security check|I am human|captcha|verify (you are|your identity)|security verification/i.test(
      text,
    )
  )
    return "manual_review";
  return null;
}
async function get(session: string) {
  return (await observe(session)) as Observation;
}
async function click(session: string, selector: string) {
  const r = (await notte([
    "page",
    "click",
    "--session-id",
    session,
    selector,
  ])) as { success?: boolean };
  if (r.success !== true) throw Error("Portal action did not succeed.");
}
async function fill(session: string, selector: string, value: string) {
  const r = (await notte([
    "page",
    "fill",
    "--session-id",
    session,
    selector,
    value,
  ])) as { success?: boolean };
  if (r.success !== true) throw Error("Portal field could not be filled.");
}
async function js<T>(session: string, code: string): Promise<T> {
  const r = (await notte([
    "page",
    "eval-js",
    "--session-id",
    session,
    code,
  ])) as { data?: { markdown?: string }; success?: boolean };
  if (r.success !== true || !r.data?.markdown)
    throw Error("Portal inspection did not return readable data.");
  return JSON.parse(r.data.markdown) as T;
}
async function navigate(session: string, url: string) {
  safeUrl(url);
  await notte(["page", "goto", "--session-id", session, url]);
  return get(session);
}
async function purchaser(session: string, o: Observation) {
  if (guard(o)) return o;
  const text = o.space?.description ?? "";
  if (
    text.includes("E-mail used at Costco") &&
    text.includes('name="p2"') &&
    text.includes("View Digital Code")
  ) {
    await fill(
      session,
      'input[name="p2"]',
      recipientEmailSchema.parse(process.env.COSTCO_PURCHASER_EMAIL),
    );
    await click(session, 'button[name="submitBtn"]');
    return get(session);
  }
  return o;
}
function securityCheck(session: string) {
  let attempted = false;
  return async (o: Observation) => {
    if (attempted || guard(o) !== "manual_review") return o;
    const target = securityCheckboxTarget(o.space?.description ?? "");
    if (!target) return o;
    attempted = true;
    try {
      await click(session, target);
      // Allow the provider's redirect to settle. Never click twice or wait on a puzzle.
      let after = o;
      for (let attempt = 0; attempt < 3; attempt++) {
        await delay(750);
        after = await get(session);
        if (
          guard(after) !== "manual_review" ||
          !securityCheckboxTarget(after.space?.description ?? "")
        )
          return after;
      }
      return after;
    } catch {
      return o;
    }
  };
}
async function accessOrder(
  session: string,
  o: Observation,
  security: ReturnType<typeof securityCheck>,
) {
  o = await security(o);
  o = await purchaser(session, o);
  return security(o);
}
function cardSections(text: string) {
  const matches = [...text.matchAll(/_\[:\](\d) of 5/g)];
  if (matches.length !== 5 || matches.some((m, i) => Number(m[1]) !== i + 1))
    throw Error("Portal must show exactly five individual Subway $20 cards.");
  return matches.map((m, i) =>
    text.slice(m.index, matches[i + 1]?.index ?? text.length),
  );
}
async function discover(session: string, o: Observation, privateUrl: string) {
  const text = o.space?.description ?? "";
  const sections = cardSections(text);
  const orderNumber = text.match(/Order Number:\s*([0-9]+)/)?.[1];
  if (!orderNumber) throw Error("Portal order identity could not be verified.");
  const buttons = await js<{ name: string; text: string }[]>(
    session,
    'JSON.stringify(Array.from(document.querySelectorAll("button")).filter(b=>b.textContent.trim()==="Send Gift").map(b=>({name:b.getAttribute("name"),text:b.textContent.trim()})))',
  );
  if (buttons.length !== 5)
    throw Error("Portal card controls changed; manual review required.");
  return sections.map((section, i) => {
    if (
      !section.includes("Subway® $20 eGift Cards") ||
      !/^j_idt[\w:]+$/.test(buttons[i].name)
    )
      throw Error("Portal card identity could not be verified.");
    return {
      slot: i + 1,
      fingerprint: digest(orderNumber + ":" + (i + 1)),
      url: privateUrl,
      label: `Subway $20 · card ${i + 1} of 5`,
      selector: `button[name="${buttons[i].name}"]`,
      previouslySent: /Emailed to /i.test(section),
      previousConfirmationHash: digest(deliveryConfirmation(section)),
    };
  });
}
export async function inspectOrder(id: string) {
  const order = (await portalRpc("", "order_claim", { id })) as Order;
  let session = order.session_id;
  try {
    let o: Observation;
    if (!session) {
      session = await startPrivateSession();
      await portalRpc("", "order_status", {
        id,
        status: "inspecting",
        sessionId: session,
      });
      o = await navigate(session, order.private_url);
    } else o = await get(session);
    o = await accessOrder(session, o, securityCheck(session));
    const status = guard(o);
    if (status) {
      await portalRpc("", "order_status", { id, status, sessionId: session });
      if (status === "blocked") await stopSession(session);
      return { status };
    }
    const cards = await discover(session, o, order.private_url);
    await portalRpc("", "cards", { id, cards });
    return {
      status: "ready",
      cardCount: 5,
      previouslySent: cards.filter((c) => c.previouslySent).map((c) => c.slot),
    };
  } catch {
    await portalRpc("", "order_status", {
      id,
      status: "blocked",
      ...(session ? { sessionId: session } : {}),
    });
    if (session) await stopSession(session).catch(() => {});
    throw Error(
      "Portal inspection stopped. Check the Notte console and order status; no delivery was sent.",
    );
  }
}
const fields = {
  recipientName: 'input[name="recipientName"]',
  recipientEmail: 'input[name="recipientEmail"]',
  confirmEmail: 'input[name="confirmEmail"]',
  deliveryDate_input: 'input[name="deliveryDate_input"]',
  fromName: 'input[name="fromName"]',
  message: 'textarea[name="message"]',
};
type Form = {
  url: string;
  values: Record<string, string>;
  hidden: Record<string, string>;
  submit: { name: string; label: string }[];
};
async function form(session: string) {
  return js<Form>(
    session,
    'JSON.stringify({url:location.href,values:Object.fromEntries(Array.from(document.querySelectorAll("input[name],textarea[name]")).filter(e=>e.type!=="hidden").map(e=>[e.name,e.value])),hidden:Object.fromEntries(Array.from(document.querySelectorAll("input[type=hidden][name]")).map(e=>[e.name,e.value])),submit:Array.from(document.querySelectorAll("button[type=submit]")).map(b=>({name:b.name,label:b.textContent.trim()}))})',
  );
}
function expected(job: Job) {
  return {
    recipientName: job.recipient_name,
    recipientEmail: job.recipient_email,
    confirmEmail: job.recipient_email,
    deliveryDate_input: deliveryDate(),
    fromName: "Penny",
    message: DEMO_MESSAGE,
  };
}
function checkForm(f: Form, job: Job) {
  safeUrl(f.url);
  for (const [k, v] of Object.entries(expected(job)))
    if (f.values[k] !== v)
      throw Error("Prepared portal fields changed. Submission is blocked.");
  if (
    f.submit.length !== 1 ||
    !["Send", "Resend"].includes(f.submit[0].label) ||
    !/^j_idt\w+$/.test(f.submit[0].name)
  )
    throw Error("The portal submission control changed.");
}
function dateISO() {
  const [m, d, y] = deliveryDate().split("/");
  return `${y}-${m}-${d}`;
}
async function prepareJob(job: Job) {
  let session = job.session_id;
  try {
    recipientEmailSchema.parse(job.recipient_email);
    let o: Observation;
    if (!session) {
      session = await startPrivateSession();
      await portalRpc("", "job_session", { id: job.id, sessionId: session });
      o = await navigate(session, job.private_url);
    } else o = await get(session);
    const security = securityCheck(session);
    o = await accessOrder(session, o, security);
    // A resumed challenge may reveal a form. Re-enter through the order to
    // independently verify the assigned card before overwriting all fields.
    if (
      !guard(o) &&
      (o.space?.description ?? "").includes('name="recipientName"')
    ) {
      o = await accessOrder(
        session,
        await navigate(session, job.private_url),
        security,
      );
    }
    let status = guard(o);
    if (status) {
      await portalRpc("", "job_status", {
        id: job.id,
        status,
        sessionId: session,
      });
      if (status === "blocked") await stopSession(session);
      return { status };
    }
    // Only choose a Send Gift control from the observed five-card list, never a guessed selector.
    const cards = await discover(session, o, job.private_url);
    const card = cards[job.slot - 1];
    const identity = await portalRpc("", "card_identity", {
      orderId: job.order_id,
      slot: job.slot,
    });
    if (
      card.fingerprint !== identity.fingerprint ||
      (card.previouslySent && !job.demo_reuse)
    )
      throw Error("Card identity changed or demo reuse is not authorized.");
    await click(session, card.selector);
    o = await security(await get(session));
    status = guard(o);
    if (status) {
      await portalRpc("", "job_status", {
        id: job.id,
        status,
        sessionId: session,
      });
      return { status };
    }
    const text = o.space?.description ?? "";
    for (const name of Object.keys(fields))
      if (!text.includes(`name="${name}"`))
        throw Error("Portal form fields changed.");
    for (const [name, value] of Object.entries(expected(job)))
      await fill(session, fields[name as keyof typeof fields], value);
    const prepared = await form(session);
    checkForm(prepared, job);
    await portalRpc("", "job_status", {
      id: job.id,
      status: "awaiting_approval",
      sessionId: session,
      date: dateISO(),
      approvalHash: digest(JSON.stringify(prepared)),
      previousConfirmationHash: card.previousConfirmationHash,
    });
    return {
      status: "awaiting_approval",
      slot: job.slot,
      recipientName: job.recipient_name,
      recipientEmail: job.recipient_email,
      date: deliveryDate(),
      fromName: "Penny",
      message: DEMO_MESSAGE,
      button: prepared.submit[0].label,
    };
  } catch {
    await portalRpc("", "job_status", {
      id: job.id,
      status: "blocked",
      ...(session ? { sessionId: session } : {}),
    });
    if (session) await stopSession(session).catch(() => {});
    throw Error(
      "Delivery preparation stopped for manual review. Nothing was sent.",
    );
  }
}
export async function prepareDelivery(reservationId: string, orderId: string) {
  return prepareJob(
    (await portalRpc("", "prepare", { reservationId, orderId })) as Job,
  );
}
export async function resumeDelivery(id: string) {
  const job = (await portalRpc("", "job_resume", { id })) as Job;
  return prepareJob(job);
}
export async function restartDelivery(id: string) {
  const previous = (await portalRpc("", "job", { id })) as Job;
  // Claim first: an already approved/uncertain job cannot be restarted.
  const job = (await portalRpc("", "job_restart", { id })) as Job;
  if (previous.session_id)
    await stopSession(previous.session_id).catch(() => {});
  return prepareJob(job);
}
export async function submitDelivery(id: string) {
  const job = (await portalRpc("", "job", { id })) as Job;
  if (job.status !== "awaiting_approval" || !job.session_id)
    throw Error("Delivery is not ready for approval.");
  const session = job.session_id;
  if (!job.previous_confirmation_hash)
    throw Error(
      "Prepared portal form needs to be prepared again before approval.",
    );
  const o = await securityCheck(session)(await get(session));
  if (guard(o))
    throw Error("Portal security verification requires manual completion.");
  const prepared = await form(session);
  checkForm(prepared, job);
  const approvalHash = digest(JSON.stringify(prepared));
  if (approvalHash !== job.approval_hash)
    throw Error("Prepared portal form changed. Submission is blocked.");
  await portalRpc("", "approve", { id, approvalHash }); // Atomic claim: no second submit, including after a crash.
  try {
    await click(session, `button[name="${prepared.submit[0].name}"]`);
    const after = await get(session);
    const text = after.space?.description ?? "";
    // Only the portal's card-specific confirmation is proof; a click is never success.
    let success = false;
    try {
      const section = cardSections(text)[job.slot - 1];
      success =
        digest(deliveryConfirmation(section)) !==
          job.previous_confirmation_hash &&
        section.includes(
          `Emailed to ${job.recipient_email} on ${deliveryDate()}`,
        );
    } catch {}
    await portalRpc("", "submission_result", {
      id,
      status: success ? "submitted" : "uncertain",
      ...(success ? { evidenceHash: digest(JSON.stringify(after)) } : {}),
    });
    await stopSession(session).catch(() => {});
    return { status: success ? "submitted" : "uncertain" };
  } catch {
    await portalRpc("", "submission_result", { id, status: "uncertain" }).catch(
      () => {},
    );
    await stopSession(session).catch(() => {});
    return { status: "uncertain" };
  }
}
