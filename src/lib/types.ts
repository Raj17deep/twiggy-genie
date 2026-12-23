// Core domain types. Dataset ids (R001, D0001) are preserved verbatim.

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export type VegType = "veg" | "egg" | "nonveg";
export const DIETS: Diet[] = ["veg", "jain", "eggetarian", "nonveg"];
export const ALLERGENS = [
  "peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish",
] as const;
export const CITIES = [
  "Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune",
] as const;

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string;
  description: string; // raw seed text — NEVER emitted to clients/LLMs
  lat: number; lng: number; rating: number; open_hours: string;
  is_open: boolean; price_band: number;
}

export interface Dish {
  id: string; restaurant_id: string; name: string; veg_type: VegType;
  jain_friendly: boolean; spice_level: number; allergens: string[];
  price: number; prep_minutes: number; rating: number;
}

export interface User {
  id: string; email: string; passwordHash: string; name: string;
  address: string; city: string; lat: number; lng: number;
  diet: Diet; allergens: string[]; budget: number; createdAt: string;
}

export interface CartItem { dishId: string; qty: number; unitPrice: number; }
export interface Cart {
  id: string; userId: string; items: CartItem[]; updatedAt: string;
}

export type OrderStatus =
  | "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY"
  | "DELIVERED" | "CANCELLED";
export const ORDER_FLOW: OrderStatus[] = [
  "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED",
];

export interface OrderItem {
  dishId: string; name: string; restaurantId: string; restaurantName: string;
  qty: number; unitPrice: number;
}
export interface Order {
  id: string; userId: string; total: number; address: string; city: string;
  placedAt: string; confirmationId: string; etaMinutes: number;
  items: OrderItem[]; cancelledAt: string | null;
}

export interface Confirmation {
  id: string; userId: string; cartHash: string; total: number;
  address: string; requiresHighValueConfirm: boolean;
  requiresBudgetOverride: boolean; expiresAt: string;
  usedAt: string | null; superseded: boolean; orderId: string | null;
  createdAt: string;
}

export type AgentState =
  | "IDLE" | "CLARIFYING" | "BUILDING_CART" | "PREVIEWED"
  | "PLACED" | "TRACKING";

export interface ChatSession {
  id: string; userId: string; state: AgentState;
  pendingConfirmationId: string | null; pendingTotal: number | null;
  pendingFlags: { highValue: boolean; budgetOverride: boolean } | null;
  awaitingExtraConfirm: boolean; lastDishId: string | null;
  lastOrderId: string | null; hinglish: boolean; updatedAt: string;
}

/** Structured tool error — stable codes an external agent can act on. */
export class ToolError extends Error {
  code: string;
  details: Record<string, unknown>;
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, ...this.details } };
  }
}

export function publicUser(u: User) {
  return {
    id: u.id, email: u.email, name: u.name, address: u.address,
    city: u.city, diet: u.diet, allergens: u.allergens, budget: u.budget,
  };
}
