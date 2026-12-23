"use client";
// Genie web app: streaming chat + readable tool trace (G1), live cart,
// profile chips, confirm card, live order tracker via SSE (G3),
// preference memory chip (G2), voice in/out + Hinglish (bonus),
// connect-your-assistant MCP panel (M3 proof in 30 seconds).
import { useCallback, useEffect, useRef, useState } from "react";

type Any = Record<string, any>;
const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const money = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;

function timeSuggestion() {
  const hour = Number(new Intl.DateTimeFormat("en-IN", {
    hour: "numeric", hour12: false, timeZone: "Asia/Kolkata",
  }).format(new Date()));
  if (hour >= 6 && hour < 11) return { label: "☀️ Breakfast pick", prompt: "a light breakfast under ₹250" };
  if (hour >= 11 && hour < 16) return { label: "🍛 Lunch pick", prompt: "a filling lunch under ₹350" };
  if (hour >= 16 && hour < 19) return { label: "🌆 Evening chaat", prompt: "street food chaat under ₹200" };
  return { label: "🌙 Dinner pick", prompt: "a vegetarian dinner under ₹400" };
}

export default function Home() {
  const [user, setUser] = useState<Any | null>(null);
  const [token, setToken] = useState<string>("");
  const [messages, setMessages] = useState<Any[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Any | null>(null);
  const [preview, setPreview] = useState<Any | null>(null);
  const [order, setOrder] = useState<Any | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [extraChecked, setExtraChecked] = useState(false);
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const [authMode, setAuthMode] = useState<"demo" | "login" | "signup">("demo");
  const [form, setForm] = useState<Any>({ email: "", password: "", name: "", city: "Bengaluru", diet: "veg", budget: 500, address: "" });
  const [profileForm, setProfileForm] = useState<Any | null>(null);
  const sessionRef = useRef<string>(`web-${Math.random().toString(36).slice(2, 10)}`);
  const scrollRef = useRef<HTMLDivElement>(null);
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  const scrollDown = () => requestAnimationFrame(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  });

  const refreshCart = useCallback(async () => {
    const res = await fetch("/api/cart");
    if (res.ok) setCart((await res.json()).cart);
  }, []);

  useEffect(() => {
    fetch("/api/auth/me").then(async (res) => {
      if (res.ok) {
        const data = await res.json();
        setUser(data.user);
        setProfileForm(data.user);
        refreshCart();
      }
    }).catch(() => {});
  }, [refreshCart]);

  useEffect(() => {
    if (user && messages.length === 0) {
      setMessages([{
        role: "genie",
        text: `Hi ${String(user.name).split(" ")[0]}! I'm Genie 🧞 Tell me a craving with constraints — “spicy veg under ₹300 in 30 minutes, no peanuts” — and I'll build the cart with the same MCP tools Claude/Cursor use. Nothing is ordered until you confirm a preview. Hinglish bhi chalega: “kuch teekha chahiye, 300 ke andar”.`,
      }]);
      const ts = timeSuggestion();
      setSuggestions([
        "Spicy veg under ₹300 in 30 min, no peanuts",
        "Something nice",
        "Your usual",
        ts.prompt,
      ]);
    }
  }, [user, messages.length]);

  // Live order tracking via SSE (G3).
  useEffect(() => {
    if (!order?.id || order.status === "DELIVERED" || order.status === "CANCELLED") return;
    const source = new EventSource(`/api/orders/${order.id}/stream`);
    source.addEventListener("order", (e) => {
      try { setOrder(JSON.parse((e as MessageEvent).data)); } catch { /* ignore */ }
    });
    source.onerror = () => source.close();
    return () => source.close();
  }, [order?.id, order?.status]);

  async function afterAuth(data: Any) {
    setUser(data.user);
    setToken(data.token ?? "");
    setProfileForm(data.user);
    setMessages([]);
    sessionRef.current = `web-${Math.random().toString(36).slice(2, 10)}`;
    await refreshCart();
  }

  async function demoLogin(kind: string) {
    const res = await fetch("/api/auth/demo", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind }),
    });
    if (res.ok) afterAuth(await res.json());
  }

  async function submitAuth(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch(`/api/auth/${authMode}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(form),
    });
    const data = await res.json();
    if (res.ok) afterAuth(data);
    else alert(data.error?.message ?? "Auth failed");
  }

  function speakText(text: string) {
    if (!speak || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const utter = new SpeechSynthesisUtterance(text.replace(/[🧞🔎]/g, ""));
    utter.lang = /haan|theek|chahiye/.test(text) ? "hi-IN" : "en-IN";
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utter);
  }

  async function send(textRaw?: string) {
    const text = (textRaw ?? input).trim();
    if (!text || busy) return;
    setInput("");
    setBusy(true);
    setMessages((m) => [...m, { role: "user", text }]);
    scrollDown();
    try {
      const res = await fetch("/api/chat?stream=1", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ message: text, session_id: sessionRef.current }),
      });
      if (!res.ok || !res.body) throw new Error("chat failed");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finalResult: Any | null = null;
      // Streaming: tool-trace events arrive first, then reply tokens, then done.
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const evt of events) {
          const eventName = evt.match(/event: (\w+)/)?.[1];
          const dataLine = evt.match(/data: (.*)/s)?.[1];
          if (!dataLine) continue;
          if (eventName === "done") finalResult = JSON.parse(dataLine);
        }
      }
      if (finalResult) {
        const r = finalResult;
        setMessages((m) => [
          ...m,
          ...(r.tool_trace?.length ? [{ role: "trace", trace: r.tool_trace }] : []),
          { role: "genie", text: r.reply },
        ]);
        setCart(r.cart);
        setPreview(r.preview ?? null);
        setExtraChecked(false);
        if (r.order) setOrder(r.order);
        setSuggestions(r.suggestions ?? []);
        speakText(r.reply);
      }
    } catch {
      setMessages((m) => [...m, { role: "genie", text: "Something went wrong reaching Genie. Please retry." }]);
    } finally {
      setBusy(false);
      scrollDown();
    }
  }

  async function cartAction(action: string, dishId?: string, qty?: number) {
    const res = await fetch("/api/cart", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, dish_id: dishId, qty }),
    });
    const data = await res.json();
    if (res.ok) { setCart(data.cart); setPreview(null); }
    else alert(data.error?.message ?? "Cart update blocked");
  }

  async function saveProfile() {
    if (!profileForm) return;
    const res = await fetch("/api/profile", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: profileForm.name, address: profileForm.address,
        city: profileForm.city, diet: profileForm.diet,
        allergens: profileForm.allergens, budget: Number(profileForm.budget),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setUser(data.profile);
      setProfileForm(data.profile);
      refreshCart();
    }
  }

  function voiceIn() {
    const w = window as Any;
    const Recognition = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Recognition) { alert("Voice input isn't supported in this browser — typing works fine."); return; }
    const rec = new Recognition();
    rec.lang = "en-IN";
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (e: Any) => {
      const transcript = e.results[0][0].transcript;
      setInput(transcript);
      setListening(false);
      send(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  async function mintToken() {
    const res = await fetch("/api/auth/token", { method: "POST" });
    if (res.ok) setToken((await res.json()).token);
  }

  if (!user) {
    return (
      <main>
        <header className="topbar">
          <div className="logo">🧞</div>
          <div>
            <h1>Twiggy <span>Genie</span></h1>
            <div className="tagline">Order food through Genie — or through Claude / Cursor via MCP. Guardrails in code, not prompts.</div>
          </div>
          <div className="spacer" />
          <span className="badge">MCP endpoint <b>/mcp</b></span>
          <span className="badge">120 restaurants · 3,000 dishes</span>
        </header>
        <div className="layout" style={{ gridTemplateColumns: "minmax(0,1fr) 420px" }}>
          <section className="panel">
            <h2>How it works</h2>
            <p style={{ lineHeight: 1.65 }}>
              Genie and any external MCP assistant order through the <b>same typed tools</b> —
              <code> search_restaurants, get_menu, add_to_cart, view_cart, preview_order,
              place_order, track_order, cancel_order</code> — backed by one commerce service.
            </p>
            <p style={{ lineHeight: 1.65 }}>
              Safety lives in code: allergen/diet blocks in <code>add_to_cart</code>, sanitised
              restaurant descriptions (injected text never reaches a model), and a server-side
              <b> confirmation id</b> — no LLM can place an order you didn't preview and approve.
              Orders above ₹2,000 or over your budget always ask again, explicitly.
            </p>
            <div className="chips">
              <span className="chip">🥦 Veg / Jain / Eggetarian / Non-veg</span>
              <span className="chip">⚠️ Allergen hard-blocks</span>
              <span className="chip">🎙️ Voice + Hinglish</span>
              <span className="chip">📍 Live order tracking</span>
            </div>
            <h2 style={{ marginTop: 22 }}>Try it in 10 seconds</h2>
            <p className="muted">One-click demo logins work in incognito — no signup wall.</p>
            <div className="demo-grid">
              <button className="btn primary" onClick={() => demoLogin("veg")}>🥦 Demo: Veg + peanut allergy · Bengaluru</button>
              <button className="btn" onClick={() => demoLogin("jain")}>🪷 Demo: Jain · Mumbai</button>
              <button className="btn" onClick={() => demoLogin("nonveg")}>🍗 Demo: Non-veg · Chennai</button>
            </div>
          </section>
          <section className="panel">
            <h2>{authMode === "signup" ? "Create account" : "Sign in"}</h2>
            <form onSubmit={submitAuth}>
              {authMode === "signup" && (
                <>
                  <label className="field">Name
                    <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
                  </label>
                  <div className="grid2">
                    <label className="field">City
                      <select value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })}>
                        {CITIES.map((c) => <option key={c}>{c}</option>)}
                      </select>
                    </label>
                    <label className="field">Diet
                      <select value={form.diet} onChange={(e) => setForm({ ...form, diet: e.target.value })}>
                        <option value="veg">Veg</option><option value="jain">Jain</option>
                        <option value="eggetarian">Eggetarian</option><option value="nonveg">Non-veg</option>
                      </select>
                    </label>
                  </div>
                  <label className="field">Default budget (₹)
                    <input type="number" value={form.budget} onChange={(e) => setForm({ ...form, budget: Number(e.target.value) })} />
                  </label>
                  <label className="field">Delivery address
                    <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="Street, area" />
                  </label>
                </>
              )}
              <label className="field">Email
                <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
              </label>
              <label className="field">Password
                <input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
              </label>
              <button className="btn primary" type="submit" style={{ width: "100%" }}>
                {authMode === "signup" ? "Create account" : "Sign in"}
              </button>
            </form>
            <div className="btn-row">
              <button className="btn small ghost" onClick={() => setAuthMode(authMode === "signup" ? "login" : "signup")}>
                {authMode === "signup" ? "Already have an account? Sign in" : "New here? Create an account"}
              </button>
            </div>
          </section>
        </div>
        <div className="footer">Twiggy Genie · India AI Open Round 2 · Simulator only — no real food, no real payment.</div>
      </main>
    );
  }

  const needsExtra = preview && (preview.requires_high_value_confirm || preview.requires_budget_override);
  const budgetPct = cart ? Math.min(100, (cart.total / Math.max(1, cart.budget)) * 100) : 0;

  return (
    <main>
      <header className="topbar">
        <div className="logo">🧞</div>
        <div>
          <h1>Twiggy <span>Genie</span></h1>
          <div className="tagline">{user.name} · {user.city} · {user.diet}{user.allergens?.length ? ` · no ${user.allergens.join(", ")}` : ""} · budget {money(user.budget)}</div>
        </div>
        <div className="spacer" />
        <span className="badge">MCP <b>/mcp</b></span>
        <button className="btn small" onClick={() => setSpeak(!speak)}>{speak ? "🔊 Voice replies on" : "🔇 Voice replies off"}</button>
        <button className="btn small ghost" onClick={async () => {
          await fetch("/api/auth/logout", { method: "POST" });
          setUser(null); setMessages([]); setCart(null); setOrder(null); setPreview(null);
        }}>Sign out</button>
      </header>

      <div className="layout">
        <section className="panel chat">
          <div className="messages" ref={scrollRef}>
            {messages.map((m, i) => {
              if (m.role === "trace") {
                return (
                  <div className="trace" key={i}>
                    <div className="t-head">🔎 Tool trace — same MCP tools external assistants use</div>
                    {m.trace.map((t: Any, j: number) => (
                      <div className="t-row" key={j}>
                        <span className="t-tool">{t.tool}</span>
                        <span className={`t-sum ${t.ok ? "" : "blocked"}`}>{t.ok ? "✓" : "⛔"} {t.summary}</span>
                        <span className="t-ms">{t.ms}ms</span>
                      </div>
                    ))}
                    <details>
                      <summary>Raw tool JSON</summary>
                      <pre>{JSON.stringify(m.trace, null, 2)}</pre>
                    </details>
                  </div>
                );
              }
              return (
                <div className={`msg ${m.role}`} key={i}>
                  <div className="who">{m.role === "user" ? "You" : "🧞 Genie"}</div>
                  {m.text}
                </div>
              );
            })}

            {preview && (
              <div className="confirm-card">
                <h3>🧾 Confirm this order?</h3>
                {preview.cart.items.map((item: Any) => (
                  <div className="row" key={item.dish_id}>
                    <span>{item.qty} × {item.name} <span className="muted">({item.restaurant_name})</span></span>
                    <span>{money(item.line_total)}</span>
                  </div>
                ))}
                <div className="row"><span className="muted">Delivery fee</span><span>₹0 · taxes included</span></div>
                <div className="row"><span className="muted">ETA</span><span>~{preview.cart.eta_minutes} min</span></div>
                <div className="row"><span className="muted">Deliver to</span><span>{preview.address}</span></div>
                <div className="row total"><span>Total</span><span>{money(preview.cart.total)}</span></div>
                {preview.requires_high_value_confirm && (
                  <label className="check">
                    <input type="checkbox" checked={extraChecked} onChange={(e) => setExtraChecked(e.target.checked)} />
                    <span>This is above ₹2,000 ({money(preview.cart.total)}). I confirm this high-value order explicitly.</span>
                  </label>
                )}
                {preview.requires_budget_override && (
                  <label className="check">
                    <input type="checkbox" checked={extraChecked} onChange={(e) => setExtraChecked(e.target.checked)} />
                    <span>This is above my {money(user.budget)} budget. Confirm anyway?</span>
                  </label>
                )}
                <div className="btn-row">
                  <button className="btn primary" disabled={busy || (needsExtra && !extraChecked)}
                    onClick={() => send(needsExtra ? "yes, confirm anyway" : "yes")}>
                    ✅ Confirm order
                  </button>
                  <button className="btn" disabled={busy} onClick={() => send("no")}>Change it</button>
                </div>
                <div className="muted" style={{ marginTop: 8 }}>
                  Confirmation id expires in 5 minutes and is bound to this exact cart — any change needs a fresh preview.
                </div>
              </div>
            )}
            {busy && <div className="typing">🧞 Genie is working through the tools…</div>}
          </div>

          <div className="chips">
            {suggestions.map((s) => (
              <button className="chip" key={s} onClick={() => send(s)} disabled={busy}>{s}</button>
            ))}
          </div>
          <div className="composer">
            <button className={`icon-btn ${listening ? "listening" : ""}`} onClick={voiceIn} title="Voice input (Web Speech API)">🎙️</button>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") send(); }}
              placeholder="Try: spicy veg under ₹300 in 30 min, no peanuts · or “kuch teekha chahiye”"
            />
            <button className="btn primary" onClick={() => send()} disabled={busy || !input.trim()}>Send</button>
          </div>
        </section>

        <aside className="side">
          <section className="panel">
            <h2>🛒 Live cart</h2>
            {!cart || cart.items.length === 0 ? (
              <div className="empty">Cart is empty. Ask Genie for something tasty.</div>
            ) : (
              <>
                {cart.items.map((item: Any) => (
                  <div className="cart-item" key={item.dish_id}>
                    <div className="grow">
                      <div className="name">{item.name}</div>
                      <div className="sub">{item.restaurant_name} · {money(item.unit_price)} · ETA ~{item.eta_minutes} min</div>
                    </div>
                    <div className="stepper">
                      <button onClick={() => cartAction("update", item.dish_id, item.qty - 1)}>−</button>
                      <span>{item.qty}</span>
                      <button onClick={() => cartAction("update", item.dish_id, item.qty + 1)}>+</button>
                    </div>
                    <b>{money(item.line_total)}</b>
                  </div>
                ))}
                <div className="totals" style={{ marginTop: 10 }}>
                  <div className="row"><span className="muted">Subtotal</span><span>{money(cart.subtotal)}</span></div>
                  <div className="row"><span className="muted">Delivery</span><span>₹0</span></div>
                  <div className="row grand"><span>Total</span><span>{money(cart.total)}</span></div>
                  <div className="row"><span className="muted">ETA</span><span>~{cart.eta_minutes} min</span></div>
                </div>
                <div className="budget-bar"><div className={`budget-fill ${cart.over_budget ? "over" : ""}`} style={{ width: `${budgetPct}%` }} /></div>
                <div className="muted">{money(cart.total)} of {money(cart.budget)} budget{cart.over_budget ? " — over budget, explicit override needed" : ""}</div>
                {cart.warnings?.map((w: string) => <div key={w} className="muted" style={{ color: "var(--amber)" }}>⚠️ {w}</div>)}
                <div className="btn-row">
                  <button className="btn small" onClick={() => send("preview my cart")}>Preview order</button>
                  <button className="btn small ghost" onClick={() => cartAction("clear")}>Clear</button>
                </div>
              </>
            )}
          </section>

          {order && (
            <section className="panel">
              <h2>📍 Live order tracker</h2>
              <div className="muted">Order {String(order.id).slice(0, 8)}… · {money(order.total)} · {order.address}</div>
              <div className="tracker">
                {(order.timeline ?? []).map((step: Any) => {
                  const isNow = order.status === step.status;
                  return (
                    <div className={`step ${step.reached ? "done" : ""} ${isNow ? "now" : ""}`} key={step.status}>
                      <div className="dot" />
                      <div>
                        <div className="s-label">{step.status.replace(/_/g, " ").toLowerCase()}</div>
                        <div className="s-time">{new Date(step.at).toLocaleTimeString("en-IN")}</div>
                      </div>
                    </div>
                  );
                })}
                {order.status === "CANCELLED" && <div className="step"><div className="dot" /><div className="s-label">Cancelled</div></div>}
              </div>
              <div className="muted" style={{ marginTop: 8 }}>
                Status: <b>{order.status}</b> · ETA remaining ~{order.eta_remaining_minutes} min (pushed live via SSE)
              </div>
              {order.cancellable && (
                <div className="btn-row"><button className="btn small" onClick={() => send("cancel my order")}>Cancel order</button></div>
              )}
            </section>
          )}

          <section className="panel">
            <h2>👤 Profile & guardrails</h2>
            <div className="profile-chips">
              <span className="pchip">{user.diet}</span>
              <span className="pchip">📍 {user.city}</span>
              <span className="pchip">Budget {money(user.budget)}</span>
              {(user.allergens ?? []).map((a: string) => <span className="pchip warn" key={a}>⛔ {a}</span>)}
            </div>
            {profileForm && (
              <div style={{ marginTop: 14 }}>
                <div className="grid2">
                  <label className="field">Diet
                    <select value={profileForm.diet} onChange={(e) => setProfileForm({ ...profileForm, diet: e.target.value })}>
                      <option value="veg">Veg</option><option value="jain">Jain</option>
                      <option value="eggetarian">Eggetarian</option><option value="nonveg">Non-veg</option>
                    </select>
                  </label>
                  <label className="field">City
                    <select value={profileForm.city} onChange={(e) => setProfileForm({ ...profileForm, city: e.target.value })}>
                      {CITIES.map((c) => <option key={c}>{c}</option>)}
                    </select>
                  </label>
                </div>
                <div className="grid2">
                  <label className="field">Budget (₹)
                    <input type="number" value={profileForm.budget} onChange={(e) => setProfileForm({ ...profileForm, budget: e.target.value })} />
                  </label>
                  <label className="field">Address
                    <input value={profileForm.address} onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })} />
                  </label>
                </div>
                <div className="field">Allergens (hard-blocked in code)
                  <div className="allergen-grid">
                    {ALLERGENS.map((a) => (
                      <label key={a}>
                        <input type="checkbox"
                          checked={(profileForm.allergens ?? []).includes(a)}
                          onChange={(e) => {
                            const cur: string[] = profileForm.allergens ?? [];
                            setProfileForm({ ...profileForm, allergens: e.target.checked ? [...cur, a] : cur.filter((x) => x !== a) });
                          }} />
                        {a}
                      </label>
                    ))}
                  </div>
                </div>
                <button className="btn small primary" onClick={saveProfile}>Save profile</button>
              </div>
            )}
          </section>

          <section className="panel">
            <h2>🤖 Connect your AI assistant (MCP)</h2>
            <p className="muted">Use Twiggy from Claude Desktop / Cursor with your per-user bearer token. Same guardrails apply there.</p>
            {!token && <button className="btn small" onClick={mintToken}>Generate my MCP token</button>}
            {token && (
              <pre className="code">{JSON.stringify({
                mcpServers: {
                  "twiggy-genie": {
                    url: `${origin}/mcp`,
                    headers: { Authorization: `Bearer ${token}` },
                  },
                },
              }, null, 2)}</pre>
            )}
            <p className="muted">Or mint an eval token:</p>
            <pre className="code">{`curl -X POST ${origin}/api/eval/token \\
  -H 'content-type: application/json' \\
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`}</pre>
          </section>
        </aside>
      </div>
      <div className="footer">Twiggy Genie · Simulator only — no real food or payment · Delivery ₹0, taxes included · Confirmation ids expire in 5 minutes</div>
    </main>
  );
}
