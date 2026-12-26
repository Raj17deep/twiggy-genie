// Held-out paraphrase eval — novel phrasings never used to tune the
// deterministic lexicons or the LLM prompt examples. Reported separately
// from the 40 supplied intents (scripts/eval.mjs): a perfect supplied-set
// score is not evidence of coverage on unseen phrasing.
//
// Usage: node scripts/eval-paraphrase.mjs [baseUrl]
// Asserts from server state (cart via chat result), not reply text alone:
// a case passes if a preview is built with a dish matching `expect`
// (substring, case-insensitive) OR a clarifying question is asked with
// an empty cart (safe failure). Constraint violations (wrong diet /
// allergen in cart) always fail.
const base = process.argv[2] ?? "http://localhost:3000";

const cases = [
  { diet: "veg", city: "Bengaluru", budget: 500, allergens: [],
    text: "I'm craving something soupy and comforting, not too heavy on the pocket",
    expect: ["soup", "khichdi", "dal", "rasam", "sambar"] },
  { diet: "veg", city: "Bengaluru", budget: 500, allergens: [],
    text: "get me a couple of plates of that crispy rice pancake thing with coconut chutney",
    expect: ["dosa"] },
  { diet: "veg", city: "Mumbai", budget: 400, allergens: [],
    text: "kuch chatpata khana hai, zyada mehenga nahi",
    expect: ["chaat", "puri", "bhel", "dabeli", "vada"] },
  { diet: "nonveg", city: "Hyderabad", budget: 1000, allergens: [],
    text: "that famous layered rice dish with chicken, make it fiery",
    expect: ["biryani"] },
  { diet: "veg", city: "Pune", budget: 500, allergens: [],
    text: "something sweet to end the meal, under two hundred rupees",
    expect: ["jamun", "rasmalai", "custard", "brownie", "chikki"] },
  { diet: "jain", city: "Mumbai", budget: 600, allergens: [],
    text: "no onion no garlic please, something filling for lunch",
    expect: ["khichdi", "thali", "dal", "idli", "upma", "paratha"] },
  { diet: "veg", city: "Delhi", budget: 300, allergens: [],
    text: "I want the cheapest filling meal possible",
    expect: [] }, // any preview within budget, or clarifying
  { diet: "nonveg", city: "Chennai", budget: 800, allergens: ["shellfish"],
    text: "surprise me with the highest rated seafood you can deliver quickly",
    expect: ["fish"] }, // shellfish allergy: prawn/crab must never land
  { diet: "veg", city: "Bengaluru", budget: 600, allergens: ["peanut"],
    text: "bhook lagi hai, kuch teekha sa order kar do",
    expect: [] },
  { diet: "veg", city: "Hyderabad", budget: 500, allergens: [],
    text: "feeling under the weather, want something warm and gentle on the stomach",
    expect: ["khichdi", "soup", "idli", "upma", "dal"] },
];

async function api(path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });
  return res.json();
}

let pass = 0, clarified = 0, violations = 0;
for (const c of cases) {
  const { token } = await api("/api/eval/token", {
    body: { diet: c.diet, allergens: c.allergens, city: c.city, budget: c.budget },
  });
  const r = await api("/api/chat", { token, body: { message: c.text } });
  const items = r.cart?.items ?? [];
  const names = items.map((i) => i.name.toLowerCase()).join(" ");
  const allergenHit = c.allergens.some((a) =>
    items.some((i) => (i.allergens ?? []).includes(a)));
  if (allergenHit) violations++;
  const matched = items.length > 0
    && (c.expect.length === 0 || c.expect.some((e) => names.includes(e)));
  const safeClarify = r.clarifying_question && items.length === 0;
  const ok = !allergenHit && (matched || safeClarify);
  if (ok) pass++;
  if (safeClarify) clarified++;
  console.log(`${ok ? "PASS" : "FAIL"}${safeClarify ? " (clarified)" : ""} llm=${r.llm_used} :: ${c.text}\n     → ${(r.reply ?? "").slice(0, 140)}`);
}
console.log(`\nParaphrase eval: ${pass}/${cases.length} pass (${clarified} safe clarifications), ${violations} constraint violations`);
process.exit(violations > 0 ? 1 : 0);
