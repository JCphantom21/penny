"use client";
import { useEffect, useState } from "react";
type Contact = { name: string; email: string; consented_at: string } | null;
export default function EmailVerification() {
  const [contact, setContact] = useState<Contact>(null),
    [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [confirmation, setConfirmation] = useState(""),
    [consent, setConsent] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [locked, setLocked] = useState(false);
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
  useEffect(() => {
    api("contact")
      .then((d) => {
        setContact(d.contact);
        setLocked(d.locked);
      })
      .catch(() =>
        setNotice(
          "Delivery details are not available yet. Your checkout and private wallet are safe.",
        ),
      );
  }, []);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice("");
    try {
      const d = await api("save_contact", {
        name,
        email,
        emailConfirmation: confirmation,
        consent,
      });
      setContact(d.contact);
      setNotice(
        "Delivery details saved. An administrator will prepare your assigned demo card.",
      );
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="email-verification">
      <h3>Demo gift card delivery</h3>
      <p>
        Costco’s delivery provider will send your assigned card after
        administrator approval. It was previously redeemed and has $0 remaining
        balance.
      </p>
      {contact && (
        <p>
          Saved for {contact.name}: <strong>{contact.email}</strong>
        </p>
      )}
      {locked ? (
        <p>Your delivery details are locked because preparation has started.</p>
      ) : (
        <form onSubmit={save}>
          <label htmlFor="delivery-name">Recipient name</label>
          <input
            id="delivery-name"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            required
          />
          <label htmlFor="delivery-email">Email address</label>
          <input
            id="delivery-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <label htmlFor="delivery-confirmation">Confirm email address</label>
          <input
            id="delivery-confirmation"
            type="email"
            autoComplete="off"
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
            required
          />
          <label className="consent-label">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              required
            />{" "}
            I consent to receiving a previously redeemed, $0-balance demo gift
            card by email. No real payment was collected.
          </label>
          <p>
            Re-entering your email confirms its spelling; it does not verify
            mailbox ownership.
          </p>
          <button className="text-button" disabled={busy}>
            Save delivery details
          </button>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
