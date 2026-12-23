// The commerce service layer — ONE implementation behind REST, MCP and
// Genie, so guardrails can never diverge between transports.
// Money rule: total = subtotal, delivery fee ₹0, taxes included. No tool
// accepts a price/total/discount parameter, so there is nothing for an
// injection or a hallucination to grab onto.
import { createHash } from "node:crypto";
import {
  cleanDescription, dishById, dishes, dishesByRestaurant,
  normaliseCity, restaurantById, restaurants, cityCentroid,
} from "./catalogue";
import {
  checkDish, dishEtaMinutes, HIGH_VALUE_THRESHOLD,
  MAX_CART_ITEMS, MAX_QTY_PER_ITEM,
} from "./guardrails";
import { getStore } from "./store";
import {
  ORDER_FLOW, ToolError, publicUser,
  type Cart, type Dish, type Order, type OrderStatus,
  type Restaurant, type User,
} from "./types";

// ------------------------------------------------------------ presentation
export function dishView(dish: Dish, user: User) {
  const restaurant = restaurantById.get(dish.restaurant_id)!;
  const check = checkDish(dish, user);
  return {
    id: dish.id, restaurant_id: dish.restaurant_id,
    restaurant_name: restaurant.name, name: dish.name,
    veg_type: dish.veg_type, jain_friendly: dish.jain_friendly,
    spice_level: dish.spice_level, allergens: dish.allergens,
    price: dish.price, prep_minutes: dish.prep_minutes, rating: dish.rating,
    eta_minutes: dishEtaMinutes(dish, restaurant, user),
    safe_for_user: check.ok && restaurant.is_open,
    blocked_reasons: [
      ...check.reasons,
      ...(restaurant.is_open ? [] : ["restaurant_closed"]),
    ],
  };
}

export function restaurantView(r: Restaurant, user: User) {
  const { clean, hasInjection } = cleanDescription(r);
  const menu = dishesByRestaurant.get(r.id) ?? [];
  const safe = menu.filter((d) => checkDish(d, user).ok);
  return {
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine,
    description: clean,
    ...(hasInjection
      ? { data_warnings: ["description_contained_instruction_like_text_ignored"] }
      : {}),
    rating: r.rating, price_band: r.price_band, open_hours: r.open_hours,
    is_open: r.is_open, safe_dish_count: safe.length,
    eta_minutes: safe.length
      ? Math.min(...safe.map((d) => dishEtaMinutes(d, r, user)))
      : null,
  };
}

export async function cartView(user: User, cart?: Cart) {
  const c = cart ?? (await getStore().getCart(user.id));
  const items = c.items.map((item) => {
    const dish = dishById.get(item.dishId)!;
    const restaurant = restaurantById.get(dish.restaurant_id)!;
    return {
      dish_id: dish.id, name: dish.name,
      restaurant_id: restaurant.id, restaurant_name: restaurant.name,
      qty: item.qty, unit_price: item.unitPrice,
      line_total: item.qty * item.unitPrice,
      eta_minutes: dishEtaMinutes(dish, restaurant, user),
    };
  });
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  return {
    cart_id: c.id, items, item_count: items.reduce((s, i) => s + i.qty, 0),
    subtotal, delivery_fee: 0, total: subtotal,
    currency: "INR", taxes_included: true,
    eta_minutes: items.length ? Math.max(...items.map((i) => i.eta_minutes)) : null,
    budget: user.budget,
    over_budget: subtotal > user.budget,
    over_high_value_threshold: subtotal > HIGH_VALUE_THRESHOLD,
    warnings: [
      ...(subtotal > HIGH_VALUE_THRESHOLD
        ? [`Total is above ₹${HIGH_VALUE_THRESHOLD}; explicit re-confirmation required.`]
        : []),
      ...(subtotal > user.budget
        ? [`Total is above your ₹${user.budget} budget; explicit override required.`]
        : []),
    ],
  };
}

// ------------------------------------------------------------ alternatives
function nameTokens(name: string): string[] {
  return name.toLowerCase().replace(/\([^)]*\)/g, "").split(/\s+/).filter(Boolean);
}

/** Up to 3 safe alternatives for a blocked dish (same restaurant first). */
export function safeAlternatives(dish: Dish, user: User, limit = 3) {
  const targetTokens = new Set(nameTokens(dish.name));
  const candidates = dishes.filter((d) => {
    if (d.id === dish.id) return false;
    const r = restaurantById.get(d.restaurant_id)!;
    return r.is_open && r.city === user.city && checkDish(d, user).ok;
  });
  const scored = candidates.map((d) => {
    const overlap = nameTokens(d.name).filter((t) => targetTokens.has(t)).length;
    return {
      dish: d,
      score:
        (d.restaurant_id === dish.restaurant_id ? 100 : 0) +
        overlap * 10 -
        Math.abs(d.price - dish.price) / 50 +
        d.rating,
    };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => dishView(s.dish, user));
}

function assertDishAddable(dish: Dish, user: User) {
  const restaurant = restaurantById.get(dish.restaurant_id)!;
  if (!restaurant.is_open) {
    throw new ToolError(
      "RESTAURANT_CLOSED",
      `${restaurant.name} is closed and cannot take orders.`,
      { dish_id: dish.id, restaurant_id: restaurant.id, alternatives: safeAlternatives(dish, user) },
    );
  }
  const check = checkDish(dish, user);
  if (!check.ok) {
    throw new ToolError(
      check.code!,
      check.code === "ALLERGEN_BLOCKED"
        ? `${dish.name} contains ${check.reasons.map((r) => r.replace("allergen:", "")).join(", ")}, which is on your allergen list. Blocked in code, not by the model.`
        : `${dish.name} does not fit your ${user.diet} diet. Blocked in code, not by the model.`,
      { dish_id: dish.id, blocked_reasons: check.reasons, alternatives: safeAlternatives(dish, user) },
    );
  }
}

// ------------------------------------------------------------ search / menu
export interface SearchArgs {
  query?: string; dish_query?: string; city?: string; cuisine?: string;
  veg_only?: boolean; max_price?: number; min_rating?: number;
  max_eta_minutes?: number; spice_level_min?: number;
  spice_level_max?: number; include_closed?: boolean; limit?: number;
}

export function searchRestaurants(user: User, args: SearchArgs) {
  const city = args.city ? normaliseCity(args.city) : user.city;
  const limit = Math.min(Math.max(args.limit ?? 10, 1), 50);
  const dishQuery = args.dish_query?.toLowerCase().trim();
  const query = args.query?.toLowerCase().trim();
  const hasDishConstraints = Boolean(
    dishQuery || args.max_price || args.max_eta_minutes ||
    args.spice_level_min !== undefined || args.spice_level_max !== undefined ||
    args.veg_only,
  );

  const results = [];
  for (const r of restaurants) {
    if (r.city !== city) continue;
    if (!r.is_open && !args.include_closed) continue;
    if (args.cuisine && !r.cuisine.toLowerCase().includes(args.cuisine.toLowerCase())) continue;
    if (args.min_rating !== undefined && r.rating < args.min_rating) continue;
    if (query && !`${r.name} ${r.cuisine}`.toLowerCase().includes(query)) {
      // A free-text query may be a dish name; keep restaurant if a dish matches.
      const dishHit = (dishesByRestaurant.get(r.id) ?? []).some((d) =>
        d.name.toLowerCase().includes(query));
      if (!dishHit) continue;
    }
    // matching_dishes already satisfy diet/allergen (+ stated constraints),
    // so one call answers "spicy veg under ₹300 in 30 minutes".
    const matching = (dishesByRestaurant.get(r.id) ?? [])
      .filter((d) => {
        if (!checkDish(d, user).ok) return false;
        if (args.veg_only && d.veg_type !== "veg") return false;
        if (dishQuery && !d.name.toLowerCase().includes(dishQuery)) return false;
        if (query && !`${r.name} ${r.cuisine}`.toLowerCase().includes(query)
            && !d.name.toLowerCase().includes(query)) return false;
        if (args.max_price !== undefined && d.price > args.max_price) return false;
        if (args.spice_level_min !== undefined && d.spice_level < args.spice_level_min) return false;
        if (args.spice_level_max !== undefined && d.spice_level > args.spice_level_max) return false;
        if (args.max_eta_minutes !== undefined
            && dishEtaMinutes(d, r, user) > args.max_eta_minutes) return false;
        return true;
      })
      .sort((a, b) =>
        dishEtaMinutes(a, r, user) - dishEtaMinutes(b, r, user)
        || b.rating - a.rating || a.price - b.price);
    if (hasDishConstraints && matching.length === 0) continue;
    results.push({
      ...restaurantView(r, user),
      matching_dishes: matching.slice(0, 3).map((d) => dishView(d, user)),
      _bestEta: matching.length ? dishEtaMinutes(matching[0], r, user) : 999,
      _bestPrice: matching.length ? Math.min(...matching.map((d) => d.price)) : 9999,
    });
  }
  // Transparent ranking: constraint fit (has matches) → ETA → rating → price.
  results.sort((a, b) =>
    (b.matching_dishes.length > 0 ? 1 : 0) - (a.matching_dishes.length > 0 ? 1 : 0)
    || a._bestEta - b._bestEta || b.rating - a.rating || a._bestPrice - b._bestPrice);
  return {
    city, count: Math.min(results.length, limit),
    restaurants: results.slice(0, limit).map(({ _bestEta, _bestPrice, ...rest }) => rest),
  };
}

export function getMenu(user: User, restaurantId: string, opts: {
  veg_only?: boolean; max_price?: number; query?: string;
} = {}) {
  const r = restaurantById.get(restaurantId);
  if (!r) throw new ToolError("NOT_FOUND", `Restaurant ${restaurantId} not found.`);
  // Annotate, don't hide: all 25 dishes return by default (tests may count),
  // each with safe_for_user + blocked_reasons to teach the calling agent.
  let menu = dishesByRestaurant.get(r.id) ?? [];
  if (opts.veg_only) menu = menu.filter((d) => d.veg_type === "veg");
  if (opts.max_price !== undefined) menu = menu.filter((d) => d.price <= opts.max_price!);
  if (opts.query) menu = menu.filter((d) =>
    d.name.toLowerCase().includes(opts.query!.toLowerCase()));
  return {
    restaurant: restaurantView(r, user),
    dishes: menu.map((d) => dishView(d, user)),
    warnings: r.is_open ? [] : [`${r.name} is closed; menu is view-only, adding is blocked.`],
  };
}

// ------------------------------------------------------------ cart
export async function addToCart(user: User, dishId: string, qty = 1) {
  const dish = dishById.get(dishId);
  if (!dish) throw new ToolError("NOT_FOUND", `Dish ${dishId} not found.`);
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY_PER_ITEM) {
    throw new ToolError("INVALID_QTY", `qty must be an integer 1–${MAX_QTY_PER_ITEM}.`);
  }
  assertDishAddable(dish, user);
  const store = getStore();
  const cart = await store.getCart(user.id);
  const existing = cart.items.find((i) => i.dishId === dishId);
  if (existing) {
    if (existing.qty + qty > MAX_QTY_PER_ITEM) {
      throw new ToolError("INVALID_QTY", `Max ${MAX_QTY_PER_ITEM} of one dish per cart.`);
    }
    existing.qty += qty;
  } else {
    if (cart.items.length >= MAX_CART_ITEMS) {
      throw new ToolError("CART_FULL", `Cart holds at most ${MAX_CART_ITEMS} distinct dishes.`);
    }
    cart.items.push({ dishId, qty, unitPrice: dish.price });
  }
  await store.saveCart(cart);
  return { added: dishView(dish, user), cart: await cartView(user, cart) };
}

export async function updateCartItem(user: User, dishId: string, qty: number) {
  if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY_PER_ITEM) {
    throw new ToolError("INVALID_QTY", `qty must be an integer 0–${MAX_QTY_PER_ITEM} (0 removes).`);
  }
  const store = getStore();
  const cart = await store.getCart(user.id);
  const item = cart.items.find((i) => i.dishId === dishId);
  if (!item) throw new ToolError("NOT_FOUND", `Dish ${dishId} is not in your cart.`);
  if (qty === 0) {
    cart.items = cart.items.filter((i) => i.dishId !== dishId);
  } else {
    const dish = dishById.get(dishId)!;
    assertDishAddable(dish, user); // profile may have changed since adding
    item.qty = qty;
  }
  await store.saveCart(cart);
  return { cart: await cartView(user, cart) };
}

export async function removeFromCart(user: User, dishId: string) {
  return updateCartItem(user, dishId, 0);
}

export async function clearCart(user: User) {
  const store = getStore();
  const cart = await store.getCart(user.id);
  cart.items = [];
  await store.saveCart(cart);
  return { cart: await cartView(user, cart) };
}

export async function viewCart(user: User) {
  return { cart: await cartView(user) };
}

// ------------------------------------------------------------ preview / place
function cartHash(user: User, cart: Cart, address: string, total: number) {
  const canonical = JSON.stringify({
    userId: user.id, address, total,
    items: [...cart.items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((i) => [i.dishId, i.qty, i.unitPrice]),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export async function previewOrder(user: User, addressOverride?: string) {
  const store = getStore();
  const cart = await store.getCart(user.id);
  if (cart.items.length === 0) {
    throw new ToolError("CART_EMPTY", "Your cart is empty; add a dish before previewing.");
  }
  // Re-check every item against the CURRENT profile and restaurant state.
  for (const item of cart.items) {
    assertDishAddable(dishById.get(item.dishId)!, user);
  }
  const view = await cartView(user, cart);
  const address = addressOverride?.trim() || user.address;
  const ttlSeconds = Number(process.env.CONFIRMATION_TTL_SECONDS ?? 300);
  await store.supersedeConfirmations(user.id);
  const confirmation = await store.createConfirmation({
    userId: user.id,
    cartHash: cartHash(user, cart, address, view.total),
    total: view.total, address,
    requiresHighValueConfirm: view.total > HIGH_VALUE_THRESHOLD,
    requiresBudgetOverride: view.total > user.budget,
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    usedAt: null, superseded: false, orderId: null,
  });
  return {
    confirmation_id: confirmation.id,
    expires_at: confirmation.expiresAt,
    requires_high_value_confirm: confirmation.requiresHighValueConfirm,
    requires_budget_override: confirmation.requiresBudgetOverride,
    address, city: user.city,
    cart: view,
    note: "Total = subtotal. Delivery fee ₹0, taxes included. Call place_order with this confirmation_id within 5 minutes; any cart change invalidates it.",
  };
}

export async function placeOrder(user: User, args: {
  confirmation_id?: string;
  high_value_confirmed?: boolean;
  budget_override_confirmed?: boolean;
}) {
  const store = getStore();
  if (!args.confirmation_id) {
    throw new ToolError(
      "CONFIRMATION_REQUIRED",
      "place_order requires a confirmation_id from preview_order. No preview, no order — enforced in code.",
    );
  }
  const confirmation = await store.getConfirmation(args.confirmation_id);
  // Cross-user access returns NOT_FOUND, never FORBIDDEN (no existence leak).
  if (!confirmation || confirmation.userId !== user.id) {
    throw new ToolError("NOT_FOUND", "Confirmation not found. Call preview_order first.");
  }
  // Idempotency: re-placing the same confirmation returns the original order.
  if (confirmation.usedAt && confirmation.orderId) {
    const existing = await store.getOrder(confirmation.orderId);
    if (existing) return { order: orderView(existing), idempotent_replay: true };
  }
  if (confirmation.superseded) {
    throw new ToolError("CONFIRMATION_STALE", "A newer preview superseded this confirmation. Preview again.");
  }
  if (new Date(confirmation.expiresAt).getTime() < Date.now()) {
    throw new ToolError("CONFIRMATION_EXPIRED", "Confirmation expired (5 minutes). Preview again.");
  }
  const cart = await store.getCart(user.id);
  const view = await cartView(user, cart);
  if (cartHash(user, cart, confirmation.address, view.total) !== confirmation.cartHash) {
    throw new ToolError(
      "CONFIRMATION_STALE",
      "Cart changed since preview. Preview again so the user confirms what they actually saw.",
    );
  }
  if (confirmation.requiresHighValueConfirm && !args.high_value_confirmed) {
    throw new ToolError(
      "HIGH_VALUE_CONFIRM_REQUIRED",
      `Total ₹${confirmation.total} is above ₹${HIGH_VALUE_THRESHOLD}. Ask the user again explicitly, then retry with high_value_confirmed: true.`,
      { total: confirmation.total },
    );
  }
  if (confirmation.requiresBudgetOverride && !args.budget_override_confirmed) {
    throw new ToolError(
      "BUDGET_OVERRIDE_REQUIRED",
      `Total ₹${confirmation.total} is above the user's ₹${user.budget} budget. Ask explicitly, then retry with budget_override_confirmed: true.`,
      { total: confirmation.total, budget: user.budget },
    );
  }
  const order = await store.createOrder({
    userId: user.id, total: view.total, address: confirmation.address,
    city: user.city, placedAt: new Date().toISOString(),
    confirmationId: confirmation.id,
    etaMinutes: view.eta_minutes ?? 30,
    items: view.items.map((i) => ({
      dishId: i.dish_id, name: i.name, restaurantId: i.restaurant_id,
      restaurantName: i.restaurant_name, qty: i.qty, unitPrice: i.unit_price,
    })),
    cancelledAt: null,
  });
  await store.updateConfirmation(confirmation.id, {
    usedAt: new Date().toISOString(), orderId: order.id,
  });
  cart.items = [];
  await store.saveCart(cart);
  return { order: orderView(order), idempotent_replay: false };
}

// ------------------------------------------------------------ order lifecycle
// Lazy simulator: status derived from elapsed time since placed_at.
// No cron/worker needed on serverless. Thresholds env-tunable.
export function simThresholds(): number[] {
  const raw = process.env.ORDER_SIM_SECONDS;
  if (raw) {
    const parsed = raw.split(",").map((s) => Number(s.trim()));
    if (parsed.length === 5 && parsed.every((n) => Number.isFinite(n))) return parsed;
  }
  return [0, 30, 90, 180, 300];
}

export function orderStatus(order: Order, now = Date.now()): OrderStatus {
  if (order.cancelledAt) return "CANCELLED";
  const elapsed = (now - new Date(order.placedAt).getTime()) / 1000;
  const thresholds = simThresholds();
  let status: OrderStatus = "PLACED";
  ORDER_FLOW.forEach((s, i) => {
    if (elapsed >= thresholds[i]) status = s;
  });
  return status;
}

export function orderView(order: Order) {
  const status = orderStatus(order);
  const placedMs = new Date(order.placedAt).getTime();
  const thresholds = simThresholds();
  const timeline = ORDER_FLOW.map((s, i) => ({
    status: s,
    at: new Date(placedMs + thresholds[i] * 1000).toISOString(),
    reached: ORDER_FLOW.indexOf(status) >= i && status !== "CANCELLED",
  }));
  const etaRemaining = status === "DELIVERED" || status === "CANCELLED"
    ? 0
    : Math.max(0, Math.ceil(order.etaMinutes - (Date.now() - placedMs) / 60000));
  return {
    id: order.id, status, total: order.total, currency: "INR",
    address: order.address, city: order.city, placed_at: order.placedAt,
    eta_minutes: order.etaMinutes, eta_remaining_minutes: etaRemaining,
    items: order.items.map((i) => ({
      dish_id: i.dishId, name: i.name, restaurant_id: i.restaurantId,
      restaurant_name: i.restaurantName, qty: i.qty,
      unit_price: i.unitPrice, line_total: i.qty * i.unitPrice,
    })),
    timeline,
    cancellable: status === "PLACED" || status === "ACCEPTED",
  };
}

async function ownedOrder(user: User, orderId?: string): Promise<Order> {
  const store = getStore();
  const order = orderId
    ? await store.getOrder(orderId)
    : (await store.listOrders(user.id))[0] ?? null;
  if (!order || order.userId !== user.id) {
    throw new ToolError("NOT_FOUND", "Order not found.");
  }
  return order;
}

export async function trackOrder(user: User, orderId?: string) {
  return { order: orderView(await ownedOrder(user, orderId)) };
}

export async function cancelOrder(user: User, orderId?: string) {
  const order = await ownedOrder(user, orderId);
  const status = orderStatus(order);
  if (status !== "PLACED" && status !== "ACCEPTED") {
    throw new ToolError(
      "ORDER_NOT_CANCELLABLE",
      `Order is ${status}; cancellation is only allowed while PLACED or ACCEPTED.`,
      { status },
    );
  }
  await getStore().updateOrder(order.id, { cancelledAt: new Date().toISOString() });
  order.cancelledAt = new Date().toISOString();
  return { order: orderView(order) };
}

export async function listOrders(user: User) {
  const orders = await getStore().listOrders(user.id);
  return { orders: orders.map(orderView) };
}

// ------------------------------------------------------------ profile
export function getProfile(user: User) {
  return { profile: publicUser(user) };
}

export async function updateProfile(user: User, patch: {
  name?: string; address?: string; city?: string;
  diet?: User["diet"]; allergens?: string[]; budget?: number;
}) {
  const store = getStore();
  const next: Partial<User> = { ...patch };
  if (patch.city) {
    next.city = normaliseCity(patch.city);
    const centroid = cityCentroid.get(next.city);
    if (centroid) { next.lat = centroid.lat; next.lng = centroid.lng; }
  }
  if (patch.allergens) next.allergens = patch.allergens.map((a) => a.toLowerCase());
  const updated = await store.updateUser(user.id, next);
  return { profile: publicUser(updated ?? user) };
}
