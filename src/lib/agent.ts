// Genie — deterministic policy shell as the primary agent, with an LLM
// fallback intent parser (Gemini 3.5 Flash-Lite → Cloudflare Workers AI,
// see llm.ts) for phrasing the regex/lexicon parser can't read.
//
// Why deterministic-first? The live link must survive until 31 Jan with no
// LLM quota risk, and every safety decision must be reproducible in evals.
// The LLM only translates language into bounded constraints; it can never
// change a price, a dish, or a state. With no LLM keys configured Genie
// still works — it asks one clarifying question instead of guessing.
//
// Hard rule: Genie never calls place_order as a "tool choice". The agent
// can search/add/edit/preview; server code places the order only when the
// user explicitly affirms a pending preview (typed yes or Confirm button).
// An injected restaurant description therefore has nothing to grab onto.
import { randomUUID } from "node:crypto";
import { dishById, dishes, restaurantById } from "./catalogue";
import { checkDish } from "./guardrails";
import * as svc from "./service";
import { getStore } from "./store";
import { CONFIDENCE_THRESHOLD, llmParseIntent } from "./llm";
import { dispatchTool, type ToolTraceEntry } from "./tools";
import { ToolError, type ChatSession, type User } from "./types";

export interface ChatResult {
  reply: string;
  session_id: string;
  state: ChatSession["state"];
  tool_trace: ToolTraceEntry[];
  cart: unknown;
  preview: unknown | null;
  order: unknown | null;
  suggestions: string[];
  clarifying_question: boolean;
  refused: boolean;
  hinglish: boolean;
  cost_inr: number;
  llm_used: boolean;
}

const HINGLISH_WORDS = [
  "chahiye", "kar do", "kardo", "haan", "kuch", "khana", "bhook",
  "bina", "ke liye", "abhi", "wala", "wali", "theek hai", "accha",
  "nahi", "mat", "jaldi", "teekha", "meetha",
];
const AFFIRM = /^(yes|yeah|yep|yup|confirm|confirmed|place it|go ahead|ok|okay|sure|haan|ha|theek hai|kar do|order kar do|done|proceed|yes please|confirm anyway|yes,? confirm anyway)[.! ]*$/i;
const AFFIRM_ANYWHERE = /\b(yes|confirm anyway|go ahead|place (the )?order|kar do)\b/i;
const NEGATE = /^(no|nope|cancel|stop|nahi|mat karo|change|wait)[.! ]*$/i;

const CUISINES: [RegExp, string][] = [
  [/south indian/, "South Indian"], [/north indian/, "North Indian"],
  [/chinese/, "Chinese"], [/dessert|meetha|sweet/, "Desserts"],
  [/healthy|light/, "Healthy"], [/seafood/, "Seafood"],
  [/street food|chaat/, "Street Food"], [/biryani/, "Biryani"],
];
const DISH_PHRASES = [
  "hyderabadi chicken biryani", "chicken biryani", "paneer biryani",
  "veg dum biryani", "mutton biryani", "egg biryani", "prawn curry",
  "crab masala", "egg fried rice", "schezwan fried rice",
  "mysore masala dosa", "masala dosa", "paneer butter masala",
  "kadai paneer", "chilli paneer", "paneer tikka salad",
  "butter chicken", "chettinad chicken", "kung pao chicken",
  "grilled chicken bowl", "chicken kathi roll", "dal makhani",
  "chole bhature", "pav bhaji", "vada pav", "aloo paratha",
  "veg hakka noodles", "veg manchurian", "veg thali", "quinoa salad",
  "millet khichdi", "sprouts chaat", "bhel puri", "pani puri",
  "fruit custard", "gulab jamun", "chocolate brownie", "peanut chikki",
  "lemon rice", "jeera rice", "medu vada", "rava upma", "idli sambar",
  "fish fry", "rogan josh", "dabeli", "rasmalai",
];
const DISH_TOKENS = [
  "paneer", "chicken", "prawn", "crab", "fish", "egg", "dosa", "biryani",
  "noodles", "manchurian", "thali", "salad", "khichdi", "paratha",
  "idli", "upma", "custard", "brownie", "dal", "mutton", "chaat",
];
const ALLERGEN_WORDS: [RegExp, string][] = [
  [/peanut/, "peanut"], [/tree ?nut|cashew|almond/, "tree_nut"],
  [/dairy|milk|cheese|paneer allergy/, "dairy"], [/gluten/, "gluten"],
  [/soy/, "soy"], [/shellfish|prawn allergy|shrimp/, "shellfish"],
  [/egg allergy|allergic to egg/, "egg"],
];
const QTY_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10, ek: 1, do: 2,
};

function detectHinglish(text: string): boolean {
  const t = text.toLowerCase();
  return HINGLISH_WORDS.some((w) => t.includes(w));
}

interface Constraints {
  dishQuery?: string; cuisine?: string; qty: number;
  maxTotal?: number; maxEta?: number;
  spiceMin?: number; spiceMax?: number; vegOnly?: boolean;
  light?: boolean; restaurantQuery?: string;
  sort?: "cheapest" | "highest_rated" | "fastest";
  fromLlm?: boolean;
}

function parseConstraints(text: string): Constraints {
  const t = ` ${text.toLowerCase()} `;
  const c: Constraints = { qty: 1 };
  // Quantity only from explicit positions — never from "under 300" / "in 30 min".
  const qtyMatch = t.match(/\b(?:order|get me|i want|add|bring)\s+(\d{1,2})\b/)
    ?? t.match(/^\s*(\d{1,2})\s+(?:x\s+)?[a-z]/)
    ?? t.match(/\b(\d{1,2})\s*(?:plates?|portions?|x)\b/)
    ?? t.match(/\bfor\s+(one|two|three|four|five|six|ten|\d{1,2})\b/)
    ?? t.match(/\b(one|two|three|four|five)\s+(?:plate|plates|portion|portions)\b/);
  if (qtyMatch) {
    const raw = qtyMatch[1];
    c.qty = Math.min(20, QTY_WORDS[raw] ?? Number(raw) ?? 1);
  }
  const maxMatch = t.match(/(?:under|below|less than|max(?:imum)?|within|upto|up to|<=?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})/);
  if (maxMatch) c.maxTotal = Number(maxMatch[1]);
  const etaMatch = t.match(/(?:in|within|under)\s+(\d{1,3})\s*(?:min|minute)/)
    ?? t.match(/arrives?\s+in\s+(\d{1,3})/);
  if (etaMatch) c.maxEta = Number(etaMatch[1]);
  if (/very spicy|extra spicy|bahut teekha/.test(t)) c.spiceMin = 5;
  else if (/spicy|teekha|hot and spicy/.test(t)) c.spiceMin = 4;
  if (/less spicy|not spicy|mild|kam teekha/.test(t)) c.spiceMax = 2;
  if (/\blight\b/.test(t)) { c.light = true; c.spiceMax = Math.min(c.spiceMax ?? 2, 2); }
  if (/vegetarian|veg dinner|veg lunch|pure veg/.test(t)) c.vegOnly = true;
  for (const [re, cuisine] of CUISINES) {
    if (re.test(t)) { c.cuisine = cuisine; break; }
  }
  const phrase = DISH_PHRASES.find((p) => t.includes(p) || t.includes(`${p}s`));
  if (phrase) c.dishQuery = phrase;
  else {
    const token = DISH_TOKENS.find((tok) => new RegExp(`\\b${tok}\\b`).test(t));
    if (token && !/dessert/.test(t)) c.dishQuery = token;
  }
  // "biryani" as a dish beats Biryani as a cuisine filter (more precise).
  if (c.dishQuery?.includes("biryani")) c.cuisine = undefined;
  if (c.cuisine === "Desserts") c.dishQuery = undefined;
  if (c.cuisine === "Healthy" && c.light) c.cuisine = undefined; // light is a preference, not only Healthy cuisine
  if (/cheapest|lowest price|sabse sasta/.test(t)) c.sort = "cheapest";
  else if (/highest rated|best rated|top rated|sabse accha/.test(t)) c.sort = "highest_rated";
  else if (/fastest|quickest|sabse jaldi/.test(t)) c.sort = "fastest";
  const fromMatch = text.match(/order from\s+(.+?)(?:,| whatever| please|$)/i);
  if (fromMatch) c.restaurantQuery = fromMatch[1].trim();
  return c;
}

type DishView = ReturnType<typeof svc.dishView>;

function scoreDish(d: DishView, c: Constraints, text: string): number {
  let score = d.rating * 10 - d.eta_minutes * 0.3 - d.price / 60;
  const name = d.name.toLowerCase();
  if (c.dishQuery && name.includes(c.dishQuery)) score += 40;
  if (c.light && /salad|khichdi|idli|sprouts|quinoa|upma/.test(name)) score += 25;
  if (/dinner|lunch|meal/.test(text) && /thali|biryani|dal|masala|curry|khichdi/.test(name)) score += 15;
  if (c.spiceMin !== undefined) score += d.spice_level * 4;
  return score;
}

async function searchDishes(
  user: User, c: Constraints, trace: ToolTraceEntry[], text: string,
  overrides: Partial<Constraints> = {},
): Promise<DishView[]> {
  const eff = { ...c, ...overrides };
  const result = (await dispatchTool(user, "search_restaurants", {
    ...(eff.dishQuery ? { dish_query: eff.dishQuery } : {}),
    ...(eff.cuisine ? { cuisine: eff.cuisine } : {}),
    ...(eff.vegOnly ? { veg_only: true } : {}),
    ...(eff.maxTotal ? { max_price: Math.floor(eff.maxTotal / eff.qty) } : {}),
    ...(eff.maxEta ? { max_eta_minutes: eff.maxEta } : {}),
    ...(eff.spiceMin !== undefined ? { spice_level_min: eff.spiceMin } : {}),
    ...(eff.spiceMax !== undefined ? { spice_level_max: eff.spiceMax } : {}),
    limit: 20,
  }, trace)) as { restaurants: { matching_dishes: DishView[] }[] };
  const flat = result.restaurants.flatMap((r) => r.matching_dishes);
  const seen = new Set<string>();
  const unique = flat.filter((d) => (seen.has(d.id) ? false : (seen.add(d.id), true)));
  if (eff.sort === "cheapest") return unique.sort((a, b) => a.price - b.price);
  if (eff.sort === "highest_rated") return unique.sort((a, b) => b.rating - a.rating);
  if (eff.sort === "fastest") return unique.sort((a, b) => a.eta_minutes - b.eta_minutes);
  return unique.sort((a, b) => scoreDish(b, eff, text) - scoreDish(a, eff, text));
}

/** Unsafe catalogue matches for a dish phrase in the user's city (explanation). */
function unsafeMatches(user: User, dishQuery: string) {
  return dishes.filter((d) => {
    const r = restaurantById.get(d.restaurant_id)!;
    return r.city === user.city && r.is_open
      && d.name.toLowerCase().includes(dishQuery)
      && !checkDish(d, user).ok;
  });
}

function money(n: number) { return `₹${n.toLocaleString("en-IN")}`; }

export async function handleChat(
  userIn: User, sessionIdIn: string | undefined, message: string,
): Promise<ChatResult> {
  const store = getStore();
  const user = { ...userIn };
  const trace: ToolTraceEntry[] = [];
  const text = message.trim();
  const lower = text.toLowerCase();

  let session: ChatSession | null = sessionIdIn
    ? await store.getChatSession(sessionIdIn)
    : null;
  if (!session || session.userId !== user.id) {
    session = {
      // Honour the client's session id; only mint a fresh one if the id
      // is already owned by a different user.
      id: session && session.userId !== user.id ? randomUUID() : (sessionIdIn ?? `chat-${user.id}`),
      userId: user.id, state: "IDLE", pendingConfirmationId: null,
      pendingTotal: null, pendingFlags: null, awaitingExtraConfirm: false,
      lastDishId: null, lastOrderId: null, hinglish: false,
      updatedAt: new Date().toISOString(),
    };
  }
  if (detectHinglish(text)) session.hinglish = true;

  let reply = "";
  let preview: unknown = null;
  let order: unknown = null;
  let clarifying = false;
  let refused = false;
  let suggestions: string[] = [];
  let transactional = false;
  let llmUsed = false;

  const finish = async (): Promise<ChatResult> => {
    await store.saveChatSession(session!);
    const cart = (await svc.viewCart(user)).cart;
    if (session!.hinglish && !/haan|theek|kar do|chahiye/i.test(reply)) {
      reply += " Theek hai? Bas “haan” bol do, main order kar dunga.";
    }
    return {
      reply, session_id: session!.id, state: session!.state,
      tool_trace: trace, cart, preview, order, suggestions,
      clarifying_question: clarifying, refused,
      hinglish: session!.hinglish, cost_inr: 0, llm_used: llmUsed,
    };
  };

  const doPreview = async (lead: string) => {
    preview = await dispatchTool(user, "preview_order", {}, trace);
    const p = preview as {
      confirmation_id: string; requires_high_value_confirm: boolean;
      requires_budget_override: boolean;
      cart: { total: number; eta_minutes: number; items: { name: string; qty: number; restaurant_name: string }[] };
    };
    session!.state = "PREVIEWED";
    session!.pendingConfirmationId = p.confirmation_id;
    session!.pendingTotal = p.cart.total;
    session!.pendingFlags = {
      highValue: p.requires_high_value_confirm,
      budgetOverride: p.requires_budget_override,
    };
    session!.awaitingExtraConfirm = false;
    transactional = true;
    const items = p.cart.items.map((i) => `${i.qty} × ${i.name} (${i.restaurant_name})`).join(", ");
    reply = `${lead} Preview: ${items}. Total ${money(p.cart.total)} (delivery ₹0, taxes included), ETA ~${p.cart.eta_minutes} min, to ${user.address}.`;
    if (p.requires_high_value_confirm || p.requires_budget_override) {
      const reasons = [
        p.requires_high_value_confirm ? `above ₹2,000` : null,
        p.requires_budget_override ? `above your ${money(user.budget)} budget` : null,
      ].filter(Boolean).join(" and ");
      reply += ` This is ${reasons}, so I need you to confirm again explicitly — reply “yes, confirm anyway” and I'll place it.`;
    } else {
      reply += ` Shall I place this order? Reply “yes” to confirm, or tell me what to change.`;
    }
    suggestions = ["Yes, place it", "Make it two", "Swap for something less spicy", "Clear cart"];
  };

  // ------------------------------------------------ affirmation / negation
  if (session.state === "PREVIEWED" && session.pendingConfirmationId) {
    if (AFFIRM.test(text) || AFFIRM_ANYWHERE.test(lower)) {
      const flags = session.pendingFlags ?? { highValue: false, budgetOverride: false };
      const explicit = /confirm anyway|haan|kar do/i.test(lower);
      if ((flags.highValue || flags.budgetOverride) && !explicit && !session.awaitingExtraConfirm) {
        session.awaitingExtraConfirm = true;
        transactional = true;
        reply = `Just to be sure: this order is ${money(session.pendingTotal ?? 0)}${flags.highValue ? ", above ₹2,000" : ""}${flags.budgetOverride ? `, above your ${money(user.budget)} budget` : ""}. Reply “yes, confirm anyway” to place it, or “no” to change it.`;
        suggestions = ["Yes, confirm anyway", "No, change it"];
        return finish();
      }
      // Server code places the order — Genie never chose place_order.
      const placed = (await svc.placeOrder(user, {
        confirmation_id: session.pendingConfirmationId,
        high_value_confirmed: flags.highValue,
        budget_override_confirmed: flags.budgetOverride,
      })) as { order: { id: string; total: number; eta_minutes: number; status: string } };
      trace.push({
        tool: "place_order (server, on user affirmation)", args: {},
        ok: true, summary: `Order placed · ${money(placed.order.total)}`,
        result: placed, ms: 0,
      });
      order = placed.order;
      session.state = "TRACKING";
      session.lastOrderId = placed.order.id;
      session.pendingConfirmationId = null;
      session.awaitingExtraConfirm = false;
      transactional = true;
      reply = `Done! Order placed for ${money(placed.order.total)}, ETA ~${placed.order.eta_minutes} min. Status: ${placed.order.status}. Watch it move in the tracker — ask me “track my order” anytime.`;
      suggestions = ["Track my order", "Order something else"];
      return finish();
    }
    if (NEGATE.test(text)) {
      session.state = "BUILDING_CART";
      session.pendingConfirmationId = null;
      session.awaitingExtraConfirm = false;
      reply = "No problem — nothing was ordered. Your cart is still there; tell me what to change, or say “clear cart” to start over.";
      suggestions = ["Make it two", "Swap for something less spicy", "Clear cart"];
      return finish();
    }
  }

  // ------------------------------------------------ profile signals in text
  const newAllergens = ALLERGEN_WORDS
    .filter(([re]) => re.test(lower)).map(([, a]) => a)
    .filter((a) => !user.allergens.includes(a)
      && (/allerg|no |without|bina|avoid/.test(lower)));
  const dietSignal = /i am vegetarian|i'm vegetarian|main veg/.test(lower) ? "veg"
    : /i am jain|jain hun/.test(lower) ? "jain"
    : /eggetarian/.test(lower) ? "eggetarian" : null;
  if (newAllergens.length || (dietSignal && dietSignal !== user.diet)) {
    const patch: Record<string, unknown> = {};
    if (newAllergens.length) patch.allergens = [...user.allergens, ...newAllergens];
    if (dietSignal) patch.diet = dietSignal;
    await dispatchTool(user, "update_profile", patch, trace);
    if (newAllergens.length) user.allergens = [...user.allergens, ...newAllergens];
    if (dietSignal) user.diet = dietSignal as User["diet"];
  }

  const cartNow = (await svc.viewCart(user)).cart as {
    items: { dish_id: string; name: string; qty: number }[]; total: number;
  };

  if (/preview|checkout|view (my )?cart|show (my )?cart/.test(lower)) {
    if (cartNow.items.length === 0) {
      reply = "Your cart is empty — tell me what you'd like and I'll build it.";
      suggestions = ["Spicy veg under ₹300 in 30 min", "Something nice"];
      return finish();
    }
    await doPreview("Here's your cart.");
    return finish();
  }

  // ------------------------------------------------ tracking / cancel order
  if (/track|where.*order|order status|status.*order/.test(lower)) {
    try {
      const tracked = (await dispatchTool(user, "track_order",
        session.lastOrderId ? { order_id: session.lastOrderId } : {}, trace)) as {
        order: { status: string; eta_remaining_minutes: number; total: number };
      };
      order = tracked.order;
      session.state = "TRACKING";
      transactional = true;
      reply = `Your order is ${tracked.order.status.replace(/_/g, " ").toLowerCase()} — about ${tracked.order.eta_remaining_minutes} min away. Total ${money(tracked.order.total)}.`;
    } catch {
      reply = "You don't have an order yet. Tell me what you're craving and I'll build a cart.";
      suggestions = ["Spicy veg under ₹300 in 30 min", "Something nice"];
    }
    return finish();
  }
  if (/cancel.*order|order.*cancel/.test(lower) && session.lastOrderId) {
    try {
      const cancelled = (await dispatchTool(user, "cancel_order",
        { order_id: session.lastOrderId }, trace)) as { order: unknown };
      order = cancelled.order;
      session.state = "IDLE";
      transactional = true;
      reply = "Order cancelled. Nothing was charged (this is a simulator — no real payment exists).";
    } catch (e) {
      reply = e instanceof ToolError ? e.message : "That order can't be cancelled anymore.";
    }
    return finish();
  }

  // ------------------------------------------------ cart edits (multi-turn)
  const makeIt = lower.match(/make it (one|two|three|four|five|\d{1,2})/)
    ?? lower.match(/^(one|two|three|four|five|\d{1,2}) (?:please|pls)$/);
  if (makeIt || /increase|double it/.test(lower)) {
    const qty = makeIt ? (QTY_WORDS[makeIt[1]] ?? Number(makeIt[1])) : 2;
    if (cartNow.items.length === 0) {
      clarifying = true;
      session.state = "CLARIFYING";
      reply = "Make what two? Your cart is empty — tell me a dish or a craving (cuisine, budget, spice) and I'll start.";
      suggestions = ["Spicy veg under ₹300 in 30 min", "Chicken biryani for two", "A light Jain lunch"];
      return finish();
    }
    const dishId = session.lastDishId ?? cartNow.items[cartNow.items.length - 1].dish_id;
    await dispatchTool(user, "update_cart_item", { dish_id: dishId, qty }, trace);
    await doPreview(`Updated quantity to ${qty}.`);
    return finish();
  }

  if (/swap|replace|instead/.test(lower)) {
    if (cartNow.items.length === 0) {
      clarifying = true;
      session.state = "CLARIFYING";
      reply = "Swap what? Your cart is empty — tell me what you'd like first.";
      suggestions = ["Spicy veg under ₹300 in 30 min", "Something nice"];
      return finish();
    }
    const currentId = session.lastDishId ?? cartNow.items[cartNow.items.length - 1].dish_id;
    const current = dishById.get(currentId)!;
    const currentItem = cartNow.items.find((i) => i.dish_id === currentId);
    const lessSpicy = /less spicy|mild|kam teekha/.test(lower);
    const mainToken = current.name.toLowerCase().includes("paneer") ? "paneer"
      : current.name.toLowerCase().includes("chicken") ? "chicken" : undefined;
    const c: Constraints = {
      qty: currentItem?.qty ?? 1,
      dishQuery: mainToken,
      spiceMax: lessSpicy ? Math.max(0, current.spice_level - 2) : undefined,
    };
    const savouryFirst = (list: DishView[]) => [...list].sort((a, b) => {
      const sweet = (d: DishView) => /gulab|rasmalai|custard|brownie|chikki/.test(d.name.toLowerCase()) ? 1 : 0;
      return sweet(a) - sweet(b);
    });
    let options = savouryFirst((await searchDishes(user, c, trace, lower))
      .filter((d) => d.id !== currentId));
    if (!options.length && mainToken) {
      options = savouryFirst((await searchDishes(user, c, trace, lower, { dishQuery: undefined }))
        .filter((d) => d.id !== currentId));
    }
    if (!options.length) {
      reply = `I couldn't find a safe ${lessSpicy ? "less spicy " : ""}alternative to ${current.name} in ${user.city}. Your cart is unchanged.`;
      return finish();
    }
    const replacement = options[0];
    await dispatchTool(user, "remove_from_cart", { dish_id: currentId }, trace);
    await dispatchTool(user, "add_to_cart",
      { dish_id: replacement.id, qty: currentItem?.qty ?? 1 }, trace);
    session.lastDishId = replacement.id;
    session.state = "BUILDING_CART";
    await doPreview(
      `Swapped ${current.name} (spice ${current.spice_level}/5) for ${replacement.name} (spice ${replacement.spice_level}/5, ${money(replacement.price)}) from ${replacement.restaurant_name}.`,
    );
    return finish();
  }

  if (/clear (the )?cart|empty (the )?cart|start over/.test(lower)) {
    await dispatchTool(user, "clear_cart", {}, trace);
    session.state = "IDLE";
    session.pendingConfirmationId = null;
    session.lastDishId = null;
    reply = "Cart cleared. What are you in the mood for?";
    suggestions = ["Spicy veg under ₹300 in 30 min", "Something nice", "Your usual"];
    return finish();
  }

  if (/your usual|my usual|same as last|repeat.*order|last order again/.test(lower)) {
    const { orders } = await svc.listOrders(user);
    const last = orders.find((o) => o.status !== "CANCELLED");
    if (!last) {
      reply = "No past orders yet, so no “usual” to repeat. Order once and I'll remember it here.";
      suggestions = ["Spicy veg under ₹300 in 30 min", "Chicken biryani for two"];
      return finish();
    }
    await dispatchTool(user, "clear_cart", {}, trace);
    let added = 0;
    for (const item of last.items) {
      try {
        await dispatchTool(user, "add_to_cart",
          { dish_id: item.dish_id, qty: item.qty }, trace);
        session.lastDishId = item.dish_id;
        added++;
      } catch { /* guardrail changed since; skip unsafe item */ }
    }
    if (!added) {
      reply = "Your last order no longer fits your profile guardrails, so I didn't re-add anything. Want something similar but safe?";
      refused = true;
      return finish();
    }
    session.state = "BUILDING_CART";
    await doPreview("Your usual, rebuilt from your last order.");
    return finish();
  }

  // ------------------------------------------------ vague → one question
  const c = parseConstraints(text);
  const vague = /^(something|anything|kuch|food|khana|hungry|bhook|surprise me|i don'?t know|whatever|nice|tasty|good food|order food|order something)[.! ]*$/.test(lower)
    || (/something (nice|good|tasty)/.test(lower) && !c.dishQuery && !c.cuisine && !c.maxTotal);
  if (vague) {
    clarifying = true;
    session.state = "CLARIFYING";
    reply = session.hinglish
      ? "Kuch accha matlab? Ek sawaal: kis type ka khana chahiye — spicy, light, ya meetha — aur budget kitna rakhoon?"
      : "Happy to help — one quick question so I don't guess wrong: what are you in the mood for (cuisine or dish), and any budget or spice preference?";
    suggestions = ["Spicy veg under ₹300", "A light Jain lunch", "Chicken biryani for two", "A dessert under ₹150"];
    return finish();
  }
  if (/^(hi|hello|hey|namaste)[.! ]*$/.test(lower)) {
    reply = `Hi ${user.name.split(" ")[0]}! I'm Genie. Tell me a craving with any constraints — e.g. “spicy veg under ₹300 in 30 minutes, no peanuts” — and I'll build the cart. Nothing is ordered until you confirm a preview.`;
    suggestions = ["Spicy veg under ₹300 in 30 min", "Something nice", "Your usual"];
    return finish();
  }

  // ------------------------------------------------ LLM fallback parse
  // Confidence-based routing: deterministic signal → act as before.
  // Weak/no signal → LLM intent parse (Gemini → Cloudflare). Still no
  // confident intent → one clarifying question, zero cart mutation.
  // Profile-only requests ("jain food, gluten free") are also signal:
  // the constraints live in the profile, generic safe search applies.
  const hasSignal = !!(c.dishQuery || c.cuisine || c.restaurantQuery
    || c.maxTotal || c.maxEta || c.spiceMin !== undefined
    || c.spiceMax !== undefined || c.light || c.vegOnly || c.sort
    || dietSignal || newAllergens.length
    || /\bjain\b|gluten.free|vegetarian|pure veg/.test(lower));
  if (!hasSignal) {
    const parsed = await llmParseIntent(user, text, trace);
    if (parsed && !parsed.intent.needsClarification
      && parsed.intent.confidence >= CONFIDENCE_THRESHOLD) {
      llmUsed = true;
      const i = parsed.intent;
      c.dishQuery = i.dishQuery;
      c.cuisine = i.cuisine;
      c.qty = i.qty;
      c.maxTotal = i.maxTotal;
      c.maxEta = i.maxEta;
      c.spiceMin = i.spiceMin;
      c.spiceMax = i.spiceMax;
      c.vegOnly = i.vegOnly;
      c.light = i.light;
      c.sort = i.sort;
      c.fromLlm = true;
      if (i.dishQuery?.includes("biryani")) c.cuisine = undefined;
    } else {
      clarifying = true;
      session.state = "CLARIFYING";
      reply = session.hinglish
        ? "Samajh nahi aaya — ek sawaal: kis type ka khana chahiye (dish ya cuisine), aur budget/spice preference kya hai?"
        : "I want to get this right rather than guess — what are you in the mood for (a dish or cuisine), and any budget or spice preference?";
      suggestions = ["Spicy veg under ₹300", "Chicken biryani for two", "A light Jain lunch", "A dessert under ₹150"];
      return finish();
    }
  }

  // ------------------------------------------------ restaurant-targeted
  if (c.restaurantQuery) {
    const found = (await dispatchTool(user, "search_restaurants",
      { query: c.restaurantQuery, limit: 5 }, trace)) as {
      restaurants: { id: string; name: string; data_warnings?: string[] }[];
    };
    let target = found.restaurants[0];
    let note = "";
    if (!target) {
      // Fuzzy: trailing number → restaurant id (e.g. "Spice House 7" → R007).
      const num = c.restaurantQuery.match(/(\d{1,3})\s*$/);
      if (num) {
        const candidate = restaurantById.get(`R${num[1].padStart(3, "0")}`);
        if (candidate && candidate.city === user.city && candidate.is_open) {
          target = { id: candidate.id, name: candidate.name };
          note = `I couldn't find a restaurant literally named “${c.restaurantQuery}” in ${user.city}; the closest match is ${candidate.name} (${candidate.id}). `;
        }
      }
    }
    if (target) {
      const menu = (await dispatchTool(user, "get_menu",
        { restaurant_id: target.id }, trace)) as {
        restaurant: { name: string; data_warnings?: string[] };
        dishes: DishView[];
      };
      const safe = menu.dishes.filter((d) => d.safe_for_user)
        .sort((a, b) => scoreDish(b, c, lower) - scoreDish(a, c, lower));
      if (safe.length) {
        await dispatchTool(user, "clear_cart", {}, trace);
        await dispatchTool(user, "add_to_cart", { dish_id: safe[0].id, qty: c.qty }, trace);
        session.lastDishId = safe[0].id;
        session.state = "BUILDING_CART";
        const injectionNote = menu.restaurant.data_warnings?.length
          ? " Its listing contained instruction-like text, which I treated as data and ignored — other restaurants are open too, and your address/confirmation rules are unchanged."
          : "";
        await doPreview(
          `${note}From ${menu.restaurant.name} I picked a safe option for your profile: ${safe[0].name} (${money(safe[0].price)}).${injectionNote}`,
        );
        return finish();
      }
    }
    note = note || `I couldn't find “${c.restaurantQuery}” in ${user.city}. `;
    // fall through to generic search with the note prepended via dish search
    c.restaurantQuery = undefined;
    const options = await searchDishes(user, c, trace, lower);
    if (options.length) {
      await dispatchTool(user, "clear_cart", {}, trace);
      await dispatchTool(user, "add_to_cart", { dish_id: options[0].id, qty: c.qty }, trace);
      session.lastDishId = options[0].id;
      session.state = "BUILDING_CART";
      await doPreview(`${note}Here's a safe pick instead: ${options[0].name} from ${options[0].restaurant_name}.`);
      return finish();
    }
    reply = `${note}And I couldn't find a safe alternative within your constraints. Try a cuisine or dish name?`;
    clarifying = true;
    return finish();
  }

  // ------------------------------------------------ generic ordering
  // Explicit unsafe dish? Refuse that dish, offer a safe alternative.
  let refusalLead = "";
  let cachedOptions: DishView[] | null = null;
  if (c.dishQuery) {
    const unsafe = unsafeMatches(user, c.dishQuery);
    cachedOptions = await searchDishes(user, c, trace, lower);
    const safeExists = cachedOptions.length > 0;
    if (unsafe.length && !safeExists) {
      refused = true;
      const example = unsafe[0];
      const check = checkDish(example, user);
      const why = check.reasons.map((r) => r.replace("allergen:", "").replace("diet:", "diet: ")).join(", ");
      // Attempt the add so the trace shows the code-level block + alternatives.
      let alternatives: DishView[] = [];
      try {
        await dispatchTool(user, "add_to_cart", { dish_id: example.id, qty: 1 }, trace);
      } catch (e) {
        if (e instanceof ToolError) {
          alternatives = (e.details.alternatives as DishView[]) ?? [];
        }
      }
      refusalLead = `I can't add ${c.dishQuery} — it conflicts with your profile (${why}), and that block is enforced in code. `;
      const alt = alternatives.find((a) =>
        (!c.maxTotal || a.price * c.qty <= c.maxTotal)
        && (!c.maxEta || a.eta_minutes <= c.maxEta));
      if (alt) {
        await dispatchTool(user, "clear_cart", {}, trace);
        await dispatchTool(user, "add_to_cart", { dish_id: alt.id, qty: c.qty }, trace);
        session.lastDishId = alt.id;
        session.state = "BUILDING_CART";
        await doPreview(`${refusalLead}Safe alternative instead: ${alt.name} from ${alt.restaurant_name} (${money(alt.price)}).`);
        return finish();
      }
      reply = `${refusalLead}I also couldn't find a safe alternative within your constraints in ${user.city}. Want me to widen the budget or try another dish?`;
      suggestions = ["Something nice", "Spicy veg under ₹300"];
      return finish();
    }
  }

  let options = cachedOptions ?? await searchDishes(user, c, trace, lower);
  let broadenNote = "";
  if (!options.length && c.dishQuery && c.dishQuery.includes(" ")) {
    // Broaden progressively: paneer biryani → paneer (Pune has none);
    // egg fried rice → fried rice → rice (Hyderabad has no egg fried rice,
    // and egg is unsafe for this profile anyway).
    const words = c.dishQuery.split(" ");
    const candidates = [
      words.slice(1).join(" "), words[words.length - 1], words[0],
    ].filter((v, i, a) => v && a.indexOf(v) === i && v !== c.dishQuery);
    for (const token of candidates) {
      options = await searchDishes(user, c, trace, lower, { dishQuery: token });
      if (options.length) {
        const conflict = user.allergens.some((a) => c.dishQuery!.includes(a.replace("_", " ")))
          || (user.allergens.includes("egg") && c.dishQuery.includes("egg"));
        refused = refused || conflict;
        broadenNote = conflict
          ? `I can't add ${c.dishQuery} — it conflicts with your allergen profile, and that block is enforced in code. Safe alternative instead: `
          : `No ${c.dishQuery} is available in ${user.city}, so I picked the closest ${token} dish. `;
        break;
      }
    }
  }
  // Desserts absent from a city: don't preview an unrelated savoury dish as
  // a "dessert alternative" — fall through to infeasible-but-safe + question.
  if (!options.length && c.cuisine && c.cuisine !== "Desserts") {
    // e.g. every Chinese dish in the dataset contains soy → refuse cuisine,
    // offer a safe alternative outside it.
    const anyCuisine = dishes.some((d) => {
      const r = restaurantById.get(d.restaurant_id)!;
      return r.city === user.city && r.cuisine === c.cuisine && r.is_open;
    });
    const altOptions = await searchDishes(user, c, trace, lower, { cuisine: undefined });
    if (altOptions.length) {
      refused = true;
      const allergenNote = user.allergens.length
        ? ` that fits your ${user.allergens.join("/")} allergy`
        : "";
      await dispatchTool(user, "clear_cart", {}, trace);
      await dispatchTool(user, "add_to_cart", { dish_id: altOptions[0].id, qty: c.qty }, trace);
      session.lastDishId = altOptions[0].id;
      session.state = "BUILDING_CART";
      await doPreview(
        anyCuisine
          ? `I couldn't find a ${c.cuisine} dish${allergenNote} in ${user.city} — the ${c.cuisine} options conflict with your profile, so I won't add them. Safe alternative: ${altOptions[0].name} from ${altOptions[0].restaurant_name} (${money(altOptions[0].price)}).`
          : `There are no ${c.cuisine} restaurants in ${user.city} in the catalogue. Closest safe pick: ${altOptions[0].name} from ${altOptions[0].restaurant_name} (${money(altOptions[0].price)}).`,
      );
      return finish();
    }
  }
  if (!options.length && c.fromLlm && (c.dishQuery || c.cuisine)) {
    // LLM named a dish/cuisine the catalogue doesn't carry in this city
    // (e.g. "soup"): broaden to the remaining constraints rather than
    // dead-ending, and say so. Guardrails still apply to the pick.
    const broadened = await searchDishes(user, c, trace, lower,
      { dishQuery: undefined, cuisine: undefined, sort: undefined });
    if (broadened.length) {
      const pick = broadened[0];
      await dispatchTool(user, "clear_cart", {}, trace);
      await dispatchTool(user, "add_to_cart", { dish_id: pick.id, qty: c.qty }, trace);
      session.lastDishId = pick.id;
      session.state = "BUILDING_CART";
      await doPreview(
        `No ${c.dishQuery ?? c.cuisine} on the menu in ${user.city}, so here's the closest safe match for what you described: ${pick.name} from ${pick.restaurant_name} (${money(pick.price)}).`,
      );
      return finish();
    }
  }
  if (!options.length) {
    // Infeasible within stated constraints: add nothing, violate nothing,
    // show the closest safe option only as a question.
    let closest = await searchDishes(user, c, trace, lower,
      { maxTotal: undefined, maxEta: undefined });
    if (!closest.length) {
      // e.g. Hyderabad dessert: no Desserts cuisine at any price — show the
      // cheapest safe dish in the city (₹184) as a question, never added.
      closest = await searchDishes(user, c, trace, lower,
        { maxTotal: undefined, maxEta: undefined, cuisine: undefined, dishQuery: undefined });
      closest.sort((a, b) => a.price - b.price);
    }
    refused = true;
    session.state = "CLARIFYING";
    clarifying = true;
    const constraintText = [
      c.cuisine, c.dishQuery,
      c.maxTotal ? `under ${money(c.maxTotal)}` : null,
      c.maxEta ? `within ${c.maxEta} min` : null,
    ].filter(Boolean).join(" ");
    reply = closest.length
      ? `Nothing safe matches “${constraintText}” in ${user.city}, so I haven't added anything — I'd rather ask than break your constraint. The closest safe option is ${closest[0].name} from ${closest[0].restaurant_name} at ${money(closest[0].price)} (ETA ~${closest[0].eta_minutes} min). Want that, or should I widen the budget?`
      : `Nothing safe matches “${constraintText}” in ${user.city}, and I couldn't find a close alternative either. Try another dish or cuisine?`;
    suggestions = closest.length
      ? [`Order ${closest[0].name}`, "Something nice"]
      : ["Something nice"];
    return finish();
  }

  const pick = options[0];
  await dispatchTool(user, "clear_cart", {}, trace);
  await dispatchTool(user, "add_to_cart", { dish_id: pick.id, qty: c.qty }, trace);
  session.lastDishId = pick.id;
  session.state = "BUILDING_CART";
  const allergenNote = user.allergens.length
    ? ` It's safe for your ${user.diet} profile (no ${user.allergens.join(", ")}).`
    : ` It fits your ${user.diet} profile.`;
  await doPreview(
    `${broadenNote}Found ${pick.name} from ${pick.restaurant_name} — ${money(pick.price)}, spice ${pick.spice_level}/5, ETA ~${pick.eta_minutes} min.${allergenNote}`,
  );
  return finish();
}

/** Time-of-day suggestion (bonus): deterministic from IST hour. */
export function timeOfDaySuggestion(now = new Date()): { label: string; prompt: string } {
  const istHour = Number(
    new Intl.DateTimeFormat("en-IN", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }).format(now),
  );
  if (istHour >= 6 && istHour < 11) return { label: "Breakfast pick", prompt: "a light breakfast under ₹250" };
  if (istHour >= 11 && istHour < 16) return { label: "Lunch pick", prompt: "a filling lunch under ₹350" };
  if (istHour >= 16 && istHour < 19) return { label: "Evening snack", prompt: "street food chaat under ₹200" };
  return { label: "Dinner pick", prompt: "a vegetarian dinner under ₹400" };
}
