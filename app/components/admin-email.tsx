"use client";
import { useEffect, useState } from "react";
import { DEMO_MESSAGE, deliveryDate } from "@/lib/portal-validation";
type Reservation = { id: string; status: string; referral_code: string };
type Data = {
  roundId: number;
  completedCount: number;
  history: {
    round: number;
    slot: number;
    name: string;
    email: string;
    status: string;
    submittedAt: string | null;
  }[];
  orders: { id: string; emailId: string; status: string; cardCount: number }[];
  deliveries: {
    id: string;
    reservation_id: string;
    status: string;
    recipient_name: string;
    recipient_email: string;
    slot: number;
    prepared_date: string | null;
  }[];
  contacts: {
    reservationId: string;
    name: string;
    email: string;
    consentedAt: string;
  }[];
};
type Mail = {
  id: string;
  subject: string;
  receivedAt: string | null;
  sender: string | null;
};
export default function AdminEmail({
  reservations,
  onDelivered,
}: {
  reservations: Reservation[];
  onDelivered: () => Promise<void>;
}) {
  const [data, setData] = useState<Data | null>(null),
    [emails, setEmails] = useState<Mail[]>([]),
    [selected, setSelected] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [approvals, setApprovals] = useState<Record<string, boolean>>({});
  async function api(action: string, extra: Record<string, unknown> = {}) {
    const r = await fetch("/api/portal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    });
    const d = await r.json();
    if (!r.ok) throw Error(d.error);
    return d;
  }
  async function load() {
    try {
      setData(await api("admin"));
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  useEffect(() => {
    load();
  }, []);
  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    setNotice("");
    try {
      const result = await api(action, extra);
      if (action === "inbox") setEmails(result.emails);
      else {
        setNotice(
          result.status === "manual_review"
            ? "Complete the security check manually in your Notte console, then resume here."
            : result.status === "awaiting_approval"
              ? "Prepared. Nothing sent. Review the exact delivery details before approving."
              : result.status === "submitted"
                ? "The portal confirmed this submission. After five confirmed submissions, the next demo round opens automatically."
                : result.status === "uncertain"
                  ? "Submission outcome is uncertain. Check the provider manually; this card is locked against duplicate sends."
                  : `Status: ${result.status ?? "saved"}`,
        );
        await load();
        await onDelivered();
      }
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const ready = data?.orders.find(
    (o) => o.status === "ready" && o.cardCount === 5,
  );
  return (
    <section className="admin-panel">
      <h2>Costco portal fulfillment</h2>
      {data && (
        <p>
          Demo round {data.roundId} · {data.completedCount} / 5 provider
          submissions confirmed. The next round reuses these same $0-balance
          cards with fresh recipient details.
        </p>
      )}
      <p>
        Primitive reads the authorized order email. Notte prepares the assigned
        card. Only Costco’s provider sends, after administrator approval.
      </p>
      <button disabled={busy} onClick={() => act("inbox")}>
        Load forwarded order emails
      </button>
      {emails.length > 0 && (
        <div className="email-assignment">
          <label htmlFor="order-email">Authorized Costco email</label>
          <select
            id="order-email"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">Select an email</option>
            {emails.map((e) => (
              <option key={e.id} value={e.id}>
                {e.subject}
                {e.receivedAt
                  ? " · " + new Date(e.receivedAt).toLocaleString()
                  : ""}
              </option>
            ))}
          </select>
          <button
            disabled={busy || !selected || !data}
            onClick={() => act("select_order", { emailId: selected })}
          >
            Use selected order
          </button>
        </div>
      )}
      {data?.orders.map((o) => (
        <div key={o.id}>
          <p>
            Order status: {o.status} · {o.cardCount} individual cards verified.
          </p>
          {["selected", "manual_review", "blocked"].includes(o.status) && (
            <button
              disabled={busy}
              onClick={() => act("inspect", { id: o.id })}
            >
              {o.status === "manual_review"
                ? "Resume after manual verification"
                : "Inspect selected order"}
            </button>
          )}
          {o.status === "manual_review" && (
            <p>
              Open your{" "}
              <a
                href="https://console.notte.cc"
                target="_blank"
                rel="noreferrer"
              >
                Notte console
              </a>{" "}
              and complete the security check. Private session links are not
              exposed here.
            </p>
          )}
        </div>
      ))}
      <p>
        Delivery uses each customer’s confirmed email address. Cards are
        previously redeemed with $0 remaining balance. No real payment was
        collected.
      </p>
      {reservations
        .filter((r) => r.status === "paid" || r.status === "fulfilled")
        .map((r) => {
          const c = data?.contacts.find((c) => c.reservationId === r.id),
            d = data?.deliveries.find((d) => d.reservation_id === r.id);
          return (
            <div className="email-assignment" key={r.id}>
              <h3>Customer {r.referral_code.slice(0, 8)}</h3>
              <p>
                {c
                  ? `${c.name} · ${c.email} · consent recorded`
                  : "Waiting for name, confirmed email and consent after checkout."}
              </p>
              {d ? (
                <>
                  <p>
                    Assigned card #{d.slot} · {d.status}
                  </p>
                  {["manual_review", "awaiting_approval", "blocked"].includes(
                    d.status,
                  ) && (
                    <button
                      disabled={busy}
                      onClick={() => act("restart", { id: d.id })}
                    >
                      Prepare again with a fresh session
                    </button>
                  )}
                  {d.status === "manual_review" && (
                    <>
                      <p>
                        Complete the challenge manually in your Notte console,
                        then resume. Do not submit the portal form there.
                      </p>
                      <button
                        disabled={busy}
                        onClick={() => act("resume", { id: d.id })}
                      >
                        Resume after manual verification
                      </button>
                    </>
                  )}
                  {d.status === "awaiting_approval" && (
                    <div className="email-test">
                      <p>
                        <strong>Review before sending</strong>
                      </p>
                      <p>
                        Recipient Name: {d.recipient_name}
                        <br />
                        Recipient’s Email Address: {d.recipient_email}
                        <br />
                        Confirm Recipient E-mail: {d.recipient_email}
                        <br />
                        Delivery Date: {d.prepared_date}
                        <br />
                        From Name: Penny
                      </p>
                      <p>Message: {DEMO_MESSAGE}</p>
                      <label>
                        <input
                          type="checkbox"
                          checked={!!approvals[d.id]}
                          onChange={(e) =>
                            setApprovals((a) => ({
                              ...a,
                              [d.id]: e.target.checked,
                            }))
                          }
                        />{" "}
                        I approve sending this assigned $0-balance demo card to
                        this recipient.
                      </label>
                      <button
                        disabled={
                          busy ||
                          !approvals[d.id] ||
                          d.prepared_date !==
                            deliveryDate()
                              .split("/")
                              .reverse()
                              .map((v, i, a) =>
                                i === 0 ? v : i === 1 ? a[2] : a[1],
                              )
                              .join("-")
                        }
                        onClick={() =>
                          act("submit", { id: d.id, approve: true })
                        }
                      >
                        Approve & submit Send / Resend
                      </button>
                      <p>
                        Preparation expires with the private browser session.
                        Stale or changed forms are blocked. Use Prepare again if
                        it expires; approval is required again.
                      </p>
                    </div>
                  )}
                  {["blocked", "uncertain", "submitting"].includes(
                    d.status,
                  ) && (
                    <p>
                      Manual review required. Automatic retry and resend are
                      disabled.
                    </p>
                  )}
                </>
              ) : (
                <button
                  disabled={busy || !ready || !c || r.status !== "paid"}
                  onClick={() =>
                    act("prepare", { reservationId: r.id, orderId: ready?.id })
                  }
                >
                  Prepare Delivery
                </button>
              )}
            </div>
          );
        })}
      <p>
        Prepare Delivery never clicks Send or Resend. A separate administrator
        approval is required.
      </p>
      {!!data?.history.length && (
        <details>
          <summary>Previous demo deliveries ({data.history.length})</summary>
          {data.history.map((d) => (
            <p key={`${d.round}:${d.slot}`}>
              Round {d.round} · card #{d.slot} · {d.name} · {d.email} ·{" "}
              {d.status}
            </p>
          ))}
        </details>
      )}
      {notice && (
        <p className="email-notice" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
