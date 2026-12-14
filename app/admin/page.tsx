"use client";
import { useState, useEffect } from "react";
import AdminEmail from "../components/admin-email";
type Admin = {
  roundId: number;
  reservations: {
    id: string;
    card_id: number;
    status: string;
    price_cents: number;
    refund_cents: number;
    referral_code: string;
  }[];
  cards: { id: number; enabled: boolean; assigned: boolean }[];
};
export default function AdminPage() {
  const [data, setData] = useState<Admin | null>(null),
    [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function api(action: string, extra: Record<string, unknown> = {}) {
    const r = await fetch("/api/penny", {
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
    } catch {
      setData(null);
    }
  }
  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, []);
  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    setError("");
    try {
      await api(action, extra);
      setPassword("");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="admin-page">
      <a className="brand" href="/">
        <span className="logo">p</span>penny.
      </a>
      <div className="eyebrow">ADMIN WORKSPACE · SIMULATED ONLY</div>
      <h1>
        A little behind
        <br />
        the scenes<span>.</span>
      </h1>
      {!data ? (
        <form
          className="login"
          onSubmit={(e) => {
            e.preventDefault();
            act("login", { password });
          }}
        >
          <h2>Administrator sign-in</h2>
          <p>
            Use PENNY_ADMIN_PASSWORD from your local development environment
            file.
          </p>
          <label htmlFor="password">Admin password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <button className="primary" disabled={busy}>
            Sign in
          </button>
        </form>
      ) : (
        <>
          <div className="admin-toolbar">
            <p>
              Round {data.roundId} · {data.reservations.length} / 5 group spots
              occupied · $80 wholesale group cost
            </p>
            <button onClick={() => act("logout")}>Sign out</button>
          </div>
          <section className="admin-panel">
            <h2>Incoming reservations</h2>
            <p>
              Fulfillment privately delivers the assigned demo code to that
              customer’s wallet.
            </p>
            {data.reservations.length === 0 ? (
              <p>No reservations yet. Your group is ready.</p>
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Card</th>
                      <th>Status</th>
                      <th>Demo price</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.reservations.map((r) => (
                      <tr key={r.id}>
                        <td>{r.referral_code.slice(0, 8)}</td>
                        <td>#{r.card_id}</td>
                        <td>{r.status}</td>
                        <td>
                          ${((r.price_cents - r.refund_cents) / 100).toFixed(2)}
                        </td>
                        <td>
                          {r.status === "paid" ? (
                            <button
                              disabled={busy}
                              onClick={() => act("fulfill", { id: r.id })}
                            >
                              Deliver to demo wallet ↗
                            </button>
                          ) : r.status === "fulfilled" ? (
                            "Delivered"
                          ) : (
                            "Awaiting checkout"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <AdminEmail
            key={data.roundId}
            reservations={data.reservations}
            onDelivered={load}
          />
          <section className="admin-panel">
            <h2>Demo inventory</h2>
            <p>
              Five $20 demo cards. Disable or re-enable unassigned cards;
              assigned inventory is locked.
            </p>
            <div className="inventory">
              {data.cards.map((c) => (
                <div key={c.id}>
                  <strong>Subway #{c.id}</strong>
                  <span>
                    {c.assigned
                      ? "Assigned"
                      : c.enabled
                        ? "Available"
                        : "Disabled"}
                  </span>
                  <button
                    disabled={busy || c.assigned}
                    onClick={() =>
                      act("inventory", { id: c.id, enabled: !c.enabled })
                    }
                  >
                    {c.enabled ? "Disable" : "Enable"}
                  </button>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
