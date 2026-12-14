"use client";
import { useEffect, useState, useRef } from "react";
import EmailVerification from "./components/email-verification";
import {
  DEMO_CARD,
  DEMO_CARD_ONLY,
  containsNonDemoCard,
} from "@/lib/demo-payment";
type Message = { role: "user" | "assistant"; content: string };
type State = {
  roundId: number;
  remaining: number;
  capacity: number;
  priceCents: number;
  rewardEarned: boolean;
  referralCode: string;
  memory: string;
  messages: Message[];
  giftCard: string | null;
  reservation: null | {
    id: string;
    status: string;
    price_cents: number;
    refund_cents: number;
    expires_at: string;
  };
};
const money = (c: number) => `$${(c / 100).toFixed(2)}`;
export default function Home() {
  const [data, setData] = useState<State | null>(null),
    [messages, setMessages] = useState<Message[]>([]),
    [input, setInput] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [tab, setTab] = useState("chat"),
    [copied, setCopied] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const round = useRef<number | null>(null);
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
  async function refresh(initial = false) {
    try {
      const s = await api("state", {
        ref: new URLSearchParams(location.search).get("ref") || undefined,
      });
      setData(s);
      if (initial || (round.current !== null && round.current !== s.roundId)) {
        setMessages(s.messages);
        setInput("");
      }
      round.current = s.roundId;
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    refresh(true);
    const id = setInterval(() => refresh(), 12000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages, busy]);
  async function act(action: string) {
    setBusy(true);
    setError("");
    try {
      const state = await api(action);
      setData(state);
      if (action === "reserve") {
        setMessages(state.messages);
        setTab("chat");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function send(text = input) {
    if (!text.trim() || busy) return;
    if (containsNonDemoCard(text)) {
      setInput("");
      setError(DEMO_CARD_ONLY);
      return;
    }
    setInput("");
    setBusy(true);
    setError("");
    setMessages((m) => [...m, { role: "user", content: text }]);
    try {
      const r = await api("chat", { message: text });
      setMessages((m) => [...m, { role: "assistant", content: r.reply }]);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const reservation = data?.reservation;
  function useDemoCard() {
    setTab("chat");
    void send("I'd like to pay");
    setError("");
  }
  return (
    <div className="shell">
      <aside className="sidebar">
        <a className="brand" href="/">
          <span className="logo">p</span>penny
          <span className="brand-dot">.</span>
        </a>
        <div className="workspace">YOUR PERSONAL SAVINGS SPACE</div>
        <button
          className={tab === "chat" ? "nav active" : "nav"}
          onClick={() => setTab("chat")}
        >
          <span>✧</span> Talk to Penny
        </button>
        <button
          className={tab === "wallet" ? "nav active" : "nav"}
          onClick={() => setTab("wallet")}
        >
          <span>▤</span> My savings {reservation && <i>1</i>}
        </button>
        <div className="sidebar-bottom">
          <div className="small-art">↗</div>
          <h3>
            Small savings.
            <br />
            Better together.
          </h3>
          <p>Your next good deal starts with a conversation.</p>
          <div className="demo-tag">● &nbsp; HACKATHON DEMO</div>
          <a href="/admin">Admin workspace ↗</a>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <span className="status-dot" /> Penny is here for you
          </div>
          <span className="demo-pill">Simulated payments & cards</span>
        </header>
        <div className="main-content">
          <section
            className="demo-payment-banner"
            aria-label="Fake payment card for simulated checkout"
          >
            <div className="demo-payment-card">
              <div className="demo-payment-card-top">
                <strong>penny.</strong>
                <span>FAKE CARD · DEMO ONLY</span>
              </div>
              <code className="demo-payment-number">{DEMO_CARD.number}</code>
              <div className="demo-payment-fields">
                <span>
                  <small>NAME</small>
                  {DEMO_CARD.name}
                </span>
                <span>
                  <small>EXPIRY</small>
                  {DEMO_CARD.expiry}
                </span>
                <span>
                  <small>CVV</small>
                  {DEMO_CARD.cvv}
                </span>
              </div>
            </div>
            <div className="demo-payment-help">
              <h2>Try paying in chat.</h2>
              <p>
                Reserve your gift card. Penny will walk you through payment one
                question at a time. No real charge. Never enter a real payment
                card.
              </p>
              <button
                className="text-button"
                disabled={busy || reservation?.status !== "reserved"}
                onClick={useDemoCard}
              >
                Start payment chat ↗
              </button>
              <small>
                {reservation?.status === "reserved"
                  ? "Penny asks if you’re ready, then collects each fake card detail separately."
                  : "Reserve a spot first. After checkout, give Penny your real recipient name and email."}
              </small>
            </div>
          </section>
          <div className="eyebrow">A LITTLE SAVED, TOGETHER</div>
          <h1>
            {tab === "chat" ? (
              <>
                Good things come
                <br />
                in small savings<span>.</span>
              </>
            ) : (
              <>
                Your little wins<span>.</span>
              </>
            )}
          </h1>
          <p className="intro">
            {tab === "chat"
              ? "Tell me what you love. I’ll help you spend a little less on it."
              : "Your reservations, rewards, and private demo gift cards."}
          </p>
          <div className="content-grid">
            <section className="conversation">
              <div className="conversation-heading">
                <div className="avatar">✧</div>
                <div>
                  <strong>Penny</strong>
                  <small>Your personal savings agent</small>
                </div>
                <span className="live-label">LET’S SAVE</span>
              </div>
              {tab === "chat" ? (
                <>
                  <div className="messages" aria-live="polite">
                    <div className="assistant message">
                      Hey, I’m Penny. 👋
                      <br />
                      <br />A little lunch money back in your pocket? I found a
                      group deal on Subway. We’re teaming up to make everyday
                      favorites a little more affordable.
                      <br />
                      <br />
                      What do you usually like to save on?
                    </div>
                    {messages.map((m, i) => (
                      <div className={`message ${m.role}`} key={i}>
                        {m.content}
                      </div>
                    ))}
                    {busy && (
                      <div className="thinking">
                        Penny is on it <span>•••</span>
                      </div>
                    )}
                    <div ref={end} />
                  </div>
                  <div className="suggestions">
                    {[
                      "How does this work?",
                      "I love Subway for lunch",
                      "Reserve a card for me",
                    ].map((t) => (
                      <button key={t} disabled={busy} onClick={() => send(t)}>
                        {t} ↗
                      </button>
                    ))}
                  </div>
                  <form
                    className="composer"
                    onSubmit={(e) => {
                      e.preventDefault();
                      send();
                    }}
                  >
                    <input
                      aria-label="Message Penny"
                      placeholder="Ask Penny or enter the fake demo card details…"
                      value={input}
                      maxLength={2000}
                      onChange={(e) => setInput(e.target.value)}
                    />
                    <button
                      aria-label="Send message"
                      disabled={busy || !input.trim()}
                    >
                      ↑
                    </button>
                  </form>
                  <div className="composer-note">
                    A real AI assistant. A fully simulated shopping experience.
                  </div>
                </>
              ) : (
                <div className="wallet">
                  <h2>
                    {reservation
                      ? "One small win, reserved."
                      : "Your first win is waiting."}
                  </h2>
                  <p>
                    {reservation
                      ? `Your Subway card is ${reservation.status}.`
                      : "Chat with Penny or reserve today’s group offer."}
                  </p>
                  {data?.giftCard && (
                    <div className="private-card">
                      <span>PRIVATE DELIVERY · DEMO ONLY</span>
                      <h3>$20 Subway gift card</h3>
                      <code>{data.giftCard}</code>
                      <p>This simulated code has no monetary value.</p>
                    </div>
                  )}
                  {data?.memory && (
                    <div className="memory">
                      <strong>What Penny remembers</strong>
                      <p>{data.memory}</p>
                      <small>
                        Ask Penny to update or forget your shopping preferences.
                      </small>
                    </div>
                  )}
                </div>
              )}
              {error && (
                <div role="alert" className="error">
                  {error}
                </div>
              )}
            </section>
            <aside className="offer-column">
              <div className="offer-card">
                <div className="offer-top">
                  <span className="eyebrow">TODAY’S LITTLE WIN</span>
                  <span className="group-icon">♧</span>
                </div>
                <div className="gift-visual">
                  <div className="gift-label">
                    SUBWAY<span>↗</span>
                  </div>
                  <div className="gift-value">
                    $20<span>FOR YOUR NEXT LUNCH BREAK</span>
                  </div>
                  <span className="gift-demo">DEMO GIFT CARD</span>
                </div>
                <div className="offer-title">
                  <h2>A better lunch deal.</h2>
                  <p>$20 Subway gift card</p>
                </div>
                <div className="price">
                  <strong>{money(data?.priceCents ?? 1840)}</strong>
                  <s>$20.00</s>
                  <span>Save {data?.rewardEarned ? "13%" : "8%"}</span>
                </div>
                <div className="price-detail">
                  $16 card cost + $2.40 service fee (15%)
                  {data?.rewardEarned ? " − $1 referral reward" : ""}
                </div>
                <div className="supply">
                  <div>
                    <span>
                      <b>{data?.remaining ?? "—"} of 5</b> cards available
                    </span>
                    <span>
                      Round {data?.roundId ?? 1} <i />
                    </span>
                  </div>
                  <div className="progress">
                    <div
                      style={{
                        width: `${((5 - (data?.remaining ?? 5)) / 5) * 100}%`,
                      }}
                    />
                  </div>
                  <small>One card per customer. Better together.</small>
                </div>
                {!reservation ? (
                  <button
                    className="primary"
                    disabled={busy || !data || data.remaining === 0}
                    onClick={() => act("reserve")}
                  >
                    {data?.remaining === 0
                      ? "This group is full"
                      : "Save my spot"}{" "}
                    <span>↗</span>
                  </button>
                ) : (
                  <div className="reservation">
                    <div className="reservation-label">
                      ✓{" "}
                      {reservation.status === "reserved"
                        ? "Your spot is saved"
                        : reservation.status === "paid"
                          ? "Demo checkout complete"
                          : "Your demo card is ready"}
                    </div>
                    {reservation.status === "reserved" ? (
                      <>
                        <p>
                          Held until{" "}
                          {new Date(reservation.expires_at).toLocaleTimeString(
                            [],
                            { hour: "numeric", minute: "2-digit" },
                          )}
                          . Price: {money(reservation.price_cents)}
                        </p>
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={useDemoCard}
                        >
                          Pay in chat · {money(data!.priceCents)} ↗
                        </button>
                        <button
                          className="text-button"
                          disabled={busy}
                          onClick={() => act("cancel")}
                        >
                          Release my spot
                        </button>
                      </>
                    ) : (
                      <>
                        <p>
                          {reservation.status === "paid"
                            ? "Give Penny your real name, email confirmation and consent in chat. An administrator will approve delivery."
                            : "Open My savings to view your private code."}
                        </p>
                        {reservation.refund_cents > 0 && (
                          <p>$1 simulated referral refund applied.</p>
                        )}
                        <button
                          className="text-button"
                          onClick={() => setTab("wallet")}
                        >
                          View my savings ↗
                        </button>
                      </>
                    )}
                  </div>
                )}
                <p className="offer-footnote">
                  No real payment. No real gift card. Just a little demo magic.
                </p>
              </div>
              {reservation && reservation.status !== "reserved" && (
                <EmailVerification
                  key={`${data?.roundId}:${data?.messages.length}`}
                />
              )}
              <div className="referral">
                <span className="referral-icon">♡</span>
                <div>
                  <h3>A good deal is better shared.</h3>
                  <p>
                    Invite a friend. When they complete demo checkout, you earn
                    $1 off. One reward, just for you.
                  </p>
                  <button
                    disabled={!data}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(
                          `${location.origin}/?ref=${data?.referralCode}`,
                        );
                        setCopied(true);
                        setTimeout(() => setCopied(false), 3000);
                      } catch {
                        setError(
                          "Clipboard unavailable. Your referral code: " +
                            data?.referralCode,
                        );
                      }
                    }}
                  >
                    {copied ? "Link copied ✓" : "Share your invite link ↗"}
                  </button>
                  {data?.rewardEarned && (
                    <small>✓ Your $1 reward is earned.</small>
                  )}
                </div>
              </div>
            </aside>
          </div>
          <footer>
            <span>✧ Thoughtful spending starts here.</span>
            <span>Private by design. Powered by people saving together.</span>
          </footer>
        </div>
      </main>
    </div>
  );
}
