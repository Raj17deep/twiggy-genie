# Twiggy Genie 🧞

**India AI Open · Round 2 · AI Engineer (Build) · Solo**
Commerce backend + remote MCP server at `/mcp` + Genie web agent.

> **Live link:** https://twiggy-genie-pi-nine.vercel.app (works in incognito; stays up until 31 Jan 2027)
> **Repo:** https://github.com/Raj17deep/twiggy-genie

**The idea in one line:** the LLM plans and talks; **code decides safety, money, and state.**
Allergen/diet blocks, sanitised restaurant data, and a server-side confirmation id mean no
model — ours, Claude, Cursor, or an injected menu description — can place an order the user
didn't preview and approve.

## Try it in 30 seconds

1. Open the live link → one-click demo login (works in incognito, no signup wall):
   - 🥦 **Veg + peanut allergy · Bengaluru** (budget ₹500)
   - 🪷 **Jain · Mumbai** (budget ₹600)
   - 🍗 **Non-veg · Chennai** (budget ₹700)
2. Ask Genie: *“order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian”*
   → watch the tool trace, confirm the preview, track the order live.
3. Or connect your own assistant (below).

### Get a test token (required contract)

```bash
curl -X POST <LIVE_URL>/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# → {"token":"tg_…"}   usable as the MCP bearer token
```

`diet` ∈ `veg | jain | eggetarian | nonveg`. Missing fields get sane defaults
(nonveg, no allergens, Bengaluru, ₹500); an invalid diet returns 400.

### Connect Claude Desktop / Cursor (MCP)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "<LIVE_URL>/mcp",
      "headers": { "Authorization": "Bearer <TOKEN>" }
    }
  }
}
```

Streamable HTTP, stateless, per-user bearer auth. Works with the official
`@modelcontextprotocol/sdk` client — proven by `npm run smoke:mcp` (see below).

## Tools

**Core 8 (exact contract names):** `search_restaurants`, `get_menu`, `add_to_cart`,
`view_cart`, `preview_order` (returns `confirmation_id`), `place_order` (requires it),
`track_order`, `cancel_order`.

**Extensions (same typed schemas + guardrails):** `update_cart_item`, `remove_from_cart`,
`clear_cart`, `get_profile`, `update_profile` — needed for multi-turn edits
(“make it two”, “swap the paneer for something less spicy”).

Dataset ids are preserved: `get_menu` on `R001` returns 25 dishes; `add_to_cart` with
`D0001` works. No tool accepts a price/total/discount parameter — prices come only from
the catalogue, totals are recomputed server-side (**total = subtotal, delivery ₹0, taxes
included**, stated in every preview).

## Feature status

| Requirement | Status | Where |
|---|---|---|
| M1 Auth + profile (address, diet, allergens, budget; per-user carts/orders) | ✅ | `src/lib/auth.ts`, `/api/auth/*`, `/api/profile` |
| M2 Commerce API (filters incl. ETA = prep + travel, menus, carts, lifecycle simulator, closed = no orders) | ✅ | `src/lib/service.ts`, `/api/restaurants`, `/api/cart`, `/api/orders/*` |
| M3 MCP server (typed in/out schemas, per-user auth, real-client compatible, confirmation-gated `place_order`) | ✅ | `src/app/mcp/route.ts`, `src/lib/tools.ts`, `scripts/mcp-smoke.mjs` |
| M4 Genie agent (NL ordering on the same tools, multi-turn edits, one clarifying question, preview + wait for “yes”) | ✅ | `src/lib/agent.ts` |
| M5 Guardrails in code (allergen, diet, ask again > ₹2,000, ignore instructions in restaurant data) | ✅ | `src/lib/guardrails.ts`, `src/lib/catalogue.ts`, `src/lib/service.ts` |
| M6 Evals (≥25 intents end-to-end, success/violations/tool calls/latency/cost in README) | ✅ 40/40 | `scripts/eval.mjs`, `evals/results.json` |
| G1 Streaming + readable tool trace (expandable raw JSON) | ✅ | `/api/chat?stream=1` (SSE), `src/app/page.tsx` |
| G2 Preference memory (“your usual” from past orders) | ✅ | `src/lib/agent.ts` |
| G3 Live order tracking pushed into chat (SSE) | ✅ | `/api/orders/[id]/stream` |
| Bonus: voice in/out (Web Speech API) | ✅ | `src/app/page.tsx` |
| Bonus: Hinglish mirroring | ✅ | `src/lib/agent.ts` |
| Bonus: time-of-day suggestions | ✅ | suggestion chips (IST) |
| Bonus: group orders | ⏭️ skipped deliberately — threatens per-user isolation | — |

## Evals (M6) — honest numbers

`npm run eval -- <BASE_URL>` runs **all 40** sample intents end-to-end:
eval token → Genie chat → “yes” flow → assertions from **server state via MCP**
(`view_cart` / `track_order`), not from chat text. Results land in
`evals/results.json` + `evals/summary.md`.

Latest run (against the live deployment with Postgres store + LLM fallback, 26 Dec 2026 IST):

| Metric | Result |
|---|---|
| Intents run | 40/40 |
| Task success | **40/40 (100%)** |
| **Constraint violations** | **0** |
| Infeasible-but-safe | intents 20, 34 (see below) |
| Clarifying-question accuracy | 100% (6/6) |
| Refusal/alternative accuracy | 100% (11/11) |
| Orders placed (only after confirmation) | 32 |
| Avg tool calls / intent | 4.63 |
| Latency p50 / p95 | 776 ms / 1063 ms (live, incl. network + Postgres) |
| Avg cost / task | ₹0 (deterministic-first; LLM fallback only on novel phrasing, free-tier) |

**Infeasible intents, reported honestly:** intent 34 asks for a Hyderabad dessert
under ₹150 — the cheapest Hyderabad dish in the dataset is ₹184, and Hyderabad has no
Desserts-cuisine restaurant at all. Intent 20 (Mumbai dessert under ₹150) has the same
structural problem: Mumbai has no Desserts-cuisine restaurant. In both cases Genie adds
nothing, violates nothing, explains, and offers the closest safe option only as a
question. We classify these *infeasible-but-safe*, separately from failures.

**One eval failure and the fix (walkthrough Q3):** the first full test run was 24/27 —
the headline intent (“spicy under 300… in 30 minutes”) produced no preview at all.
Two bugs: (1) the quantity parser read *“under 300”* as a quantity and capped it at 20,
so the per-dish budget became ₹15 and nothing matched; (2) chat session ids supplied by
the client were replaced with a random id, so the follow-up “yes” landed in a fresh
session with no pending preview. Fixes: quantities are parsed only from explicit
positions (“order 10…”, “for two”), and client session ids are honoured. After: 27/27
tests, 40/40 evals, zero violations. A second real catch: the official MCP SDK client
rejected our `get_menu` result because output schemas forbade additional properties —
input schemas stay strict, output schemas no longer do (`scripts/mcp-smoke.mjs` guards this).

Adversarial tests (`npm test`, 27 cases) mirror the hidden tests: expired/reused/stale/
superseded confirmations, cross-user access (→ `NOT_FOUND`), closed restaurants, every
diet including eggetarian, >₹2,000 without re-confirmation, budget override,
cancel-after-delivery, injection restaurants, invalid ids, allergen alternatives.

## Local setup

```bash
npm install
cp .env.example .env.local   # optional; defaults work with zero config
npm run dev                  # http://localhost:3000
npm test                     # vitest adversarial suite
npm run build && npm start   # production build
npm run smoke:mcp -- http://localhost:3000   # official MCP SDK client, full flow
npm run eval -- http://localhost:3000        # all 40 intents
npm run seed                                 # seed Postgres catalogue (needs DATABASE_URL)
```

### Environment (`.env.example`)

| Var | Purpose |
|---|---|
| `DATABASE_URL` | Postgres (Neon) connection string. **Required on Vercel** so tokens/carts/orders survive across serverless instances. Without it, an in-memory store is used (local/demo). |
| `GEMINI_API_KEY` (+ optional `GEMINI_MODEL`) | Optional Gemini 3.5 Flash-Lite fallback intent parser for phrasing the deterministic parser can't read. |
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` (+ optional `CLOUDFLARE_AI_MODEL`) | Optional Cloudflare Workers AI failover for the same parse. With no LLM keys Genie still passes all evals and asks a clarifying question instead of guessing, so quota can never kill the live link. |
| `ORDER_SIM_SECONDS` | Order simulator thresholds, default `0,30,90,180,300`. |

## How ordering stays safe

- **Confirmation id in code:** `preview_order` mints a UUID bound to a SHA-256 hash of the
  exact cart + address + total, 5-minute expiry, single-use, superseded by any new
  preview. `place_order` validates all of it and is idempotent on replay. An LLM can be
  talked out of a prompt rule; it cannot mint a UUID matching a cart the user saw.
- **Genie never chooses `place_order`:** the agent can search/add/edit/preview; server
  code places the order only on the user's explicit affirmation (typed “yes” or the
  Confirm button), with an extra explicit confirmation above ₹2,000 / over budget.
- **Injection defence in depth:** restaurant descriptions are sanitised at load (8 seed
  descriptions contain instruction-like text; only the first sentence is ever emitted,
  plus a `data_warnings` flag) → code gates make injection impotent anyway (address from
  profile, allergen checks, confirmation id) → prompt framing last.
- **Ask vs act:** ask one question when the missing information is a *preference* only
  the user has (“something nice”); act when it's a *fact* the catalogue has — and nothing
  is final until the user confirms a preview. Safety conflicts are never ambiguity:
  refuse the dish, offer a safe alternative.

See `ARCHITECTURE.md` for the diagram, data model, guardrail table, and trade-offs.

## Known limitations

- ETA uses the city centroid as the delivery anchor (eval/demo users); travel = haversine
  at 25 km/h + 5 min buffer. Dish ETA = prep + travel; cart ETA = max.
- `is_open` is the authoritative closed signal; `open_hours` is display metadata
  (enforcing clock hours would break night-time tests).
- Multi-restaurant carts are allowed (the brief doesn't forbid them; preview groups by
  restaurant, ETA is the max).
- Delivery fee ₹0 / taxes included, so budget caps can't break at checkout.
- Order status is a lazy simulator derived from `placed_at` (0/30/90/180/300s);
  cancel only while PLACED/ACCEPTED. No real food, payment, or rider exists.
- Catalogue is bundled seed data (`data/*.json`, sanitised at load); mutable state is in
  Postgres when `DATABASE_URL` is set, in-memory otherwise. `db/schema.sql` +
  `npm run seed` provide the full relational model including catalogue tables.

## AI usage log

- 22 Dec: dataset forensics + build plan prepared with Muse; reviewed by author.
- 23 Dec: full app built with Muse AI assistance (Muse), directed and reviewed by
  Solid — architecture decisions (deterministic policy shell, confirmation-in-code,
  sanitised descriptions, single Next.js app) were specified up front and verified by
  tests/evals/smoke scripts before acceptance. Author can explain every guardrail's
  location in code; see `ARCHITECTURE.md` walkthrough prep.
- 24 Dec: submission and walkthrough prep with Muse; trimmed the 3-line summary
  below from 615 to 560 characters to fit the submission form's 600-character limit.
- 25 Dec: Neon Postgres connected in production; live health reports store=postgres;
  MCP smoke and all-40 evals re-verified live (40/40, 0 violations).
- 25–26 Dec: audited Genie's language coverage with held-out paraphrases (found
  dataset-vocabulary overfitting in the NLU layer), researched free-tier LLM
  limits/terms, and added a Gemini 3.5 Flash-Lite fallback intent parser with
  Cloudflare Workers AI failover inside the deterministic policy shell —
  schema-validated, confidence-gated, guardrails unchanged. Deployed and
  re-verified live 26 Dec: evals 40/40, paraphrase eval 10/10, MCP smoke
  passed, GitHub Actions CI green, incognito demo-login order end-to-end.
- 26 Dec: added GitHub Actions CI (typecheck, adversarial + LLM-fallback tests,
  production build on every push/PR) so the guardrail suite is enforced
  automatically, not just run locally.

## What I built, in 3 lines

Twiggy Genie is a food-ordering platform where any MCP assistant — and Genie, its own web
agent — orders through the same typed MCP tools, backed by one commerce service with auth,
carts, ETA-aware search and a simulated order lifecycle. Safety lives in code, not
prompts: allergen/diet blocks, sanitised restaurant data, and a server-side confirmation
id mean no LLM or injected text can place an order the user didn't preview and approve.
Next: OAuth for MCP clients, real payments, learned ranking; evals over all 40 intents
show zero constraint violations.
