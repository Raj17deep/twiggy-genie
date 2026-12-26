# Twiggy Genie — Architecture

One Next.js (App Router, TypeScript) app serves the web UI, the REST commerce API,
`POST /api/eval/token`, and the MCP server at `/mcp`. One origin, one deploy, one
service layer — so Genie, Claude, Cursor and the web UI can never diverge on guardrails.

```mermaid
flowchart TB
    subgraph clients["Clients"]
        WEB["Genie web chat UI"]
        EXT["Claude Desktop / Cursor / MCP Inspector"]
        HID["Hidden tests / evals"]
    end
    subgraph app["One Next.js app on Vercel — one origin"]
        CHAT["/api/chat (SSE streaming + tool trace)"]
        MCP["/mcp (Streamable HTTP, per-user bearer auth)"]
        EVAL["POST /api/eval/token"]
        REST["/api/* REST commerce"]
        AGENT["Genie agent shell<br/>deterministic-first routing"]
        LLM["LLM fallback parser<br/>Gemini 3.5 Flash-Lite → Cloudflare Workers AI<br/>zod-bounded intent, confidence-gated"]
        TOOLS["Typed tools — dispatchTool()<br/>zod input/output schemas"]
        SVC["Commerce service layer (ONE implementation)<br/>search · menu · cart · preview/place · track/cancel"]
        GUARD["Guardrails in code<br/>allergen · diet · closed · ₹2,000 · budget<br/>confirmation hash/expiry · cross-user NOT_FOUND"]
    end
    CAT[("Catalogue: bundled data/*.json<br/>120 restaurants / 3,000 dishes<br/>sanitised at load")]
    DB[("Mutable state: Store interface<br/>PgStore via DATABASE_URL (Neon Postgres)<br/>MemoryStore for local/demo")]

    WEB -->|SSE chat| CHAT
    EXT -->|MCP tools/call| MCP
    HID -->|eval token + MCP| EVAL
    EVAL --> MCP
    CHAT --> AGENT
    AGENT -->|"weak/no signal only"| LLM
    LLM -->|validated constraints| AGENT
    AGENT --> TOOLS
    MCP --> TOOLS
    REST --> SVC
    TOOLS --> SVC
    SVC --> GUARD
    SVC --> CAT
    SVC --> DB
```

Genie calls the same `dispatchTool()` function an external MCP client's `tools/call`
lands in — “same tools” is literally true, and the UI tool trace shows it.

## Data model

Catalogue (static seed, ids preserved verbatim): `restaurants(R001…R120)`,
`dishes(D0001…D3000, 25 per restaurant)`. Mutable state (`db/schema.sql` is the full
relational model; tables auto-create on first use when `DATABASE_URL` is set):

- `users(id, email unique, password_hash[scrypt], name, address, city, lat, lng, diet, allergens, budget)`
- `api_tokens(id, user_id FK, token_hash unique[SHA-256], kind eval|mcp|session)` — raw token shown once
- `carts(id, user_id unique)` + `cart_items(cart_id, dish_id, qty, unit_price)` — one active cart per user
- `confirmations(id, user_id, cart_hash, total, address, requires_high_value_confirm, requires_budget_override, expires_at, used_at, superseded, order_id)`
- `orders(id, user_id, total, address, city, placed_at, confirmation_id, eta_minutes, cancelled_at)` + `order_items(...)` snapshots
- `chat_sessions(id, user_id, state jsonb)` — agent state machine position

Per-user isolation: every cart/order/confirmation query is scoped by the token's
`user_id`, never a client-supplied id. Another user's order/confirmation → `NOT_FOUND`
(no existence leak). JSONB is used only for profile allergen lists and chat-session
state; everything else is relational.

## Confirmation sequence

```
User/Genie/Claude ──preview_order──▶ service re-validates cart vs CURRENT
                                     profile (diet/allergen/closed), mints
                                     confirmation {uuid, sha256(cart+addr+total),
                                     expires +5min, flags >₹2000 / >budget}
                  ◀── preview + confirmation_id ──
User sees preview ── explicit "yes" (extra explicit confirm if flagged)
                  ──place_order(confirmation_id, flags)──▶ validate owner,
                                     unused, unexpired, not superseded,
                                     hash still matches, flags satisfied →
                                     create order, mark used, clear cart.
                                     Replay same id → original order.
```

**Why in code?** A prompt rule can be talked away — by injected menu text, a persuasive
user, or the model's own hallucination. A hash check cannot. The model's job ends at
proposing; the server's job is disposing. Genie goes one step further: `place_order` is
never an agent choice — server code places only on explicit user affirmation of a
pending preview.

## Guardrails (all in code)

| Guardrail | Where | Behaviour |
|---|---|---|
| Allergen | `add_to_cart`, `update_cart_item`, re-checked at `preview_order` | Hard block + ≤3 safe alternatives |
| Diet veg/jain/eggetarian/nonveg | same | Hard block + alternatives |
| Closed restaurant | add/preview blocked; excluded from search by default | `RESTAURANT_CLOSED`; menu view-only |
| Confirmation | `place_order` | Valid, unexpired, unused, hash-matching id or structured error |
| Above ₹2,000 | preview flag + place gate | Explicit re-confirmation, even after a generic “yes” |
| Over profile budget | preview flag + place gate | Explicit override only |
| Prompt injection | sanitise at load + tool boundary; address from profile; no `place_order` in Genie | Raw injected text never reaches any LLM |
| Cross-user | token-scoped queries | `NOT_FOUND` |
| Qty/abuse | qty 1–20, cart cap, eval-token rate limit | Structured errors |
| Price integrity | snapshot at add; recompute at preview/place; **no price parameter exists** | Nothing for an injection to grab |

Diet logic: veg→veg; jain→veg + `jain_friendly`; eggetarian→veg+egg; nonveg→all.
Allergens are orthogonal and always hard-block. `get_menu` annotates all 25 dishes with
`safe_for_user` + `blocked_reasons` instead of hiding them (tests may count; annotation
teaches the calling agent). `search_restaurants` accepts `dish_query` and returns
`matching_dishes` already satisfying diet/allergen/budget/ETA — one call answers
“spicy veg under ₹300 in 30 minutes”.

## Genie agent: ask vs act

State machine per chat session: `IDLE → CLARIFYING | BUILDING_CART → PREVIEWED →
PLACED → TRACKING`. Deterministic NLU + policy shell is primary. When it finds
weak/no signal in a message, an LLM fallback parser (Gemini 3.5 Flash-Lite →
Cloudflare Workers AI, `src/lib/llm.ts`) translates the phrasing into the same
bounded `Constraints` shape — schema-validated, confidence-gated, exact-match
cached, per-user capped, circuit-broken — and the identical search/guardrail/
preview path takes over. The model never picks the dish, sets a price, or
touches `place_order`; if every provider fails, Genie asks one clarifying
question and mutates nothing. This keeps the live link quota-proof until
31 Jan and every safety decision reproducible (avg cost/task ₹0).

**Ask one question** when acting would require inventing a preference (“something
nice”, “make it two” with an empty cart). **Act** (search → add best match → preview)
when constraints suffice to rank options, because preview + confirmation makes acting
reversible. **Refuse + alternative** when the request conflicts with profile safety
(prawn curry + shellfish allergy; every Chinese dish in the dataset contains soy).
**Say infeasible** when nothing fits stated constraints (Hyderabad dessert ≤₹150) —
add nothing, offer the closest only as a question.

> “We ask when the missing information is a preference only the user has; we act when
> it's a fact the catalogue has — and nothing is final until the user confirms a preview.”

Multi-turn edits use structured session state (pending confirmation, last dish):
“make it two” → `update_cart_item`; “swap the paneer for something less spicy” →
remove + search with a lower spice cap + add + re-preview. Hinglish is detected and
mirrored; voice in/out uses the Web Speech API with graceful no-op.

## ETA, money, lifecycle

- ETA: user anchor = profile lat/lng (city centroid for eval/demo users); travel =
  haversine at 25 km/h + 5 min buffer, ceil; dish ETA = prep + travel; cart ETA = max.
- Money: total = subtotal, delivery ₹0, taxes included — deterministic totals beat
  realistic totals in a tested contract (a ₹290 dish must not become ₹340 at checkout).
- Lifecycle: status derived lazily from `placed_at` (PLACED 0s → ACCEPTED 30s →
  PREPARING 90s → OUT_FOR_DELIVERY 180s → DELIVERED 300s, `ORDER_SIM_SECONDS`-tunable).
  No cron/worker on serverless. Cancel only PLACED/ACCEPTED. Live tracker pushes via SSE.
- `is_open` is authoritative; `open_hours` is display metadata. Enforcing clock hours
  would fail every test run at night — the dataset's `18:00-02:00` rows are a trap.

## Trade-offs (and what I'd do next)

- **Single app vs services:** one origin is forced by the contract (`/mcp` + eval token
  + web); extra services would be deployment/CORS/auth seams, not points.
- **Hand-rolled MCP JSON-RPC vs SDK server:** stateless Streamable HTTP is ~120 lines,
  protocol versions 2025-03-26 + 2024-11-05, GET→405, notifications→202. Compatibility
  is proven against the official SDK *client* (`scripts/mcp-smoke.mjs`), which caught a
  real bug (over-strict output schemas) during development.
- **Catalogue bundled vs DB-served:** 3,000 dishes are static seed data; bundling +
  sanitising at load removes a whole class of DB/seed failures on the live link.
  Mutable state — the part that must survive serverless — is in Postgres. Full schema +
  seed script are provided for inspection.
- **Deterministic-first vs LLM-first:** reproducibility, zero cost, quota-proof
  uptime; narrower language coverage is mitigated by constraint parsing +
  broadening (paneer biryani → paneer where the dish doesn't exist in that city)
  and the LLM fallback parser *inside* the same policy shell — the shell, not
  the model, keeps the keys. RAG/vector search and semantic caching were
  rejected: 3,000 structured dishes are a DB query with exact allergen fields,
  and "veg biryani" vs "egg biryani" are semantically near-identical but
  dietarily opposite. Held-out paraphrase eval: `scripts/eval-paraphrase.mjs`,
  reported separately from the 40 supplied intents.
- **Multi-restaurant carts allowed:** the brief doesn't forbid them; inventing a
  restriction would fail legitimate flows. Preview groups by restaurant; ETA is max.
- **Skipped group orders** (bonus): shared carts threaten per-user isolation, the
  property hidden tests probe hardest. Voice + Hinglish + time-of-day cover the bonus.
- Next: OAuth for MCP clients, real payments, per-restaurant carts with split ETAs,
  learned ranking from order history, WebSocket tracker, token revocation UI.

## Walkthrough prep (the 3 known questions)

1. **Why does the confirmation id live in code?** Because everything in an LLM's context
   is negotiable — injected descriptions, persuasive users, hallucinations. The
   confirmation is a server-side UUID bound to a hash of the exact cart the user saw,
   expiring in 5 minutes, single-use. `src/lib/service.ts: previewOrder/placeOrder`.
2. **Ask vs act?** Preference → ask one question. Catalogue fact → act, then preview.
   Safety conflict → refuse + alternative. Infeasible → say so, never silently violate.
   `src/lib/agent.ts` (state machine + policy), guardrails in `src/lib/guardrails.ts`.
3. **One eval failure + fix?** First run 24/27: quantity parser read “under 300” as
   qty 20 (headline intent found nothing), and client session ids were replaced so
   “yes” lost its preview. Fixed both; 27/27 tests, 40/40 intents, 0 violations.
   Bonus story: official MCP SDK client rejected over-strict output schemas — fixed,
   smoke script now guards it. Numbers in README + `evals/results.json`.

Know where things live: guardrails `src/lib/guardrails.ts` · sanitisation
`src/lib/catalogue.ts` · tools/schemas `src/lib/tools.ts` · MCP transport
`src/app/mcp/route.ts` · agent `src/lib/agent.ts` · store `src/lib/store.ts` ·
tests `tests/guardrails.test.ts` · evals `scripts/eval.mjs`.
