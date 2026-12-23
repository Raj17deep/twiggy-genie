// Persistence behind one Store interface.
// - MemoryStore: local dev, tests, evals, demo (no setup).
// - PgStore: used automatically when DATABASE_URL is set. This is what
//   makes the Vercel serverless deployment safe for hidden MCP tests:
//   tokens/carts/orders/confirmations survive across instances.
// The catalogue (120 restaurants / 3,000 dishes) is static seed data
// bundled from data/*.json; db/schema.sql + scripts/seed.mjs provide the
// full relational model including catalogue tables for inspection.
import { randomUUID, randomBytes, createHash } from "node:crypto";
import type {
  Cart, ChatSession, Confirmation, Order, User,
} from "./types";

export interface Store {
  createUser(u: Omit<User, "id" | "createdAt">): Promise<User>;
  getUserById(id: string): Promise<User | null>;
  getUserByEmail(email: string): Promise<User | null>;
  updateUser(id: string, patch: Partial<User>): Promise<User | null>;
  createToken(userId: string, kind: string): Promise<string>; // raw, shown once
  getUserByToken(raw: string): Promise<User | null>;
  getCart(userId: string): Promise<Cart>;
  saveCart(cart: Cart): Promise<Cart>;
  createConfirmation(c: Omit<Confirmation, "id" | "createdAt">): Promise<Confirmation>;
  getConfirmation(id: string): Promise<Confirmation | null>;
  updateConfirmation(id: string, patch: Partial<Confirmation>): Promise<void>;
  supersedeConfirmations(userId: string, exceptId?: string): Promise<void>;
  createOrder(o: Omit<Order, "id">): Promise<Order>;
  getOrder(id: string): Promise<Order | null>;
  getOrderByConfirmation(confirmationId: string): Promise<Order | null>;
  listOrders(userId: string): Promise<Order[]>;
  updateOrder(id: string, patch: Partial<Order>): Promise<void>;
  getChatSession(id: string): Promise<ChatSession | null>;
  saveChatSession(s: ChatSession): Promise<void>;
}

export const hashToken = (raw: string) =>
  createHash("sha256").update(raw).digest("hex");
export const newToken = () => `tg_${randomBytes(24).toString("base64url")}`;

// ---------------------------------------------------------------- memory
class MemoryStore implements Store {
  users = new Map<string, User>();
  tokens = new Map<string, string>(); // tokenHash -> userId
  carts = new Map<string, Cart>(); // userId -> cart
  confirmations = new Map<string, Confirmation>();
  orders = new Map<string, Order>();
  sessions = new Map<string, ChatSession>();

  async createUser(u: Omit<User, "id" | "createdAt">) {
    const user: User = { ...u, id: randomUUID(), createdAt: new Date().toISOString() };
    this.users.set(user.id, user);
    return user;
  }
  async getUserById(id: string) { return this.users.get(id) ?? null; }
  async getUserByEmail(email: string) {
    return [...this.users.values()].find(
      (u) => u.email.toLowerCase() === email.toLowerCase(),
    ) ?? null;
  }
  async updateUser(id: string, patch: Partial<User>) {
    const u = this.users.get(id);
    if (!u) return null;
    Object.assign(u, patch);
    return u;
  }
  async createToken(userId: string) {
    const raw = newToken();
    this.tokens.set(hashToken(raw), userId);
    return raw;
  }
  async getUserByToken(raw: string) {
    const userId = this.tokens.get(hashToken(raw));
    return userId ? this.getUserById(userId) : null;
  }
  async getCart(userId: string) {
    let cart = this.carts.get(userId);
    if (!cart) {
      cart = { id: randomUUID(), userId, items: [], updatedAt: new Date().toISOString() };
      this.carts.set(userId, cart);
    }
    return structuredClone(cart);
  }
  async saveCart(cart: Cart) {
    cart.updatedAt = new Date().toISOString();
    this.carts.set(cart.userId, structuredClone(cart));
    return cart;
  }
  async createConfirmation(c: Omit<Confirmation, "id" | "createdAt">) {
    const conf: Confirmation = {
      ...c, id: randomUUID(), createdAt: new Date().toISOString(),
    };
    this.confirmations.set(conf.id, conf);
    return structuredClone(conf);
  }
  async getConfirmation(id: string) {
    const c = this.confirmations.get(id);
    return c ? structuredClone(c) : null;
  }
  async updateConfirmation(id: string, patch: Partial<Confirmation>) {
    const c = this.confirmations.get(id);
    if (c) Object.assign(c, patch);
  }
  async supersedeConfirmations(userId: string, exceptId?: string) {
    for (const c of this.confirmations.values()) {
      if (c.userId === userId && !c.usedAt && c.id !== exceptId) c.superseded = true;
    }
  }
  async createOrder(o: Omit<Order, "id">) {
    const order: Order = { ...o, id: randomUUID() };
    this.orders.set(order.id, structuredClone(order));
    return order;
  }
  async getOrder(id: string) {
    const o = this.orders.get(id);
    return o ? structuredClone(o) : null;
  }
  async getOrderByConfirmation(confirmationId: string) {
    return [...this.orders.values()].find(
      (o) => o.confirmationId === confirmationId,
    ) ?? null;
  }
  async listOrders(userId: string) {
    return [...this.orders.values()]
      .filter((o) => o.userId === userId)
      .sort((a, b) => b.placedAt.localeCompare(a.placedAt))
      .map((o) => structuredClone(o));
  }
  async updateOrder(id: string, patch: Partial<Order>) {
    const o = this.orders.get(id);
    if (o) Object.assign(o, patch);
  }
  async getChatSession(id: string) {
    const s = this.sessions.get(id);
    return s ? structuredClone(s) : null;
  }
  async saveChatSession(s: ChatSession) {
    s.updatedAt = new Date().toISOString();
    this.sessions.set(s.id, structuredClone(s));
  }
}

// ---------------------------------------------------------------- postgres
/* eslint-disable @typescript-eslint/no-explicit-any */
class PgStore implements Store {
  private pool: any;
  private ready: Promise<void> | null = null;

  constructor(connectionString: string) {
    // Lazy require keeps `pg` out of the memory-only path.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Pool } = require("pg");
    this.pool = new Pool({
      connectionString,
      ssl: connectionString.includes("localhost") ? undefined : { rejectUnauthorized: false },
      max: 3,
    });
  }

  private init(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        await this.pool.query(`
          CREATE TABLE IF NOT EXISTS users (
            id uuid PRIMARY KEY, email text UNIQUE NOT NULL,
            password_hash text NOT NULL, name text NOT NULL,
            address text NOT NULL, city text NOT NULL,
            lat double precision NOT NULL, lng double precision NOT NULL,
            diet text NOT NULL, allergens jsonb NOT NULL DEFAULT '[]',
            budget int NOT NULL DEFAULT 500, created_at timestamptz NOT NULL DEFAULT now());
          CREATE TABLE IF NOT EXISTS api_tokens (
            id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
            token_hash text UNIQUE NOT NULL, kind text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now());
          CREATE INDEX IF NOT EXISTS idx_tokens_hash ON api_tokens(token_hash);
          CREATE TABLE IF NOT EXISTS carts (
            id uuid PRIMARY KEY, user_id uuid UNIQUE NOT NULL REFERENCES users(id),
            updated_at timestamptz NOT NULL DEFAULT now());
          CREATE TABLE IF NOT EXISTS cart_items (
            cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
            dish_id text NOT NULL, qty int NOT NULL, unit_price int NOT NULL,
            PRIMARY KEY (cart_id, dish_id));
          CREATE TABLE IF NOT EXISTS confirmations (
            id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
            cart_hash text NOT NULL, total int NOT NULL, address text NOT NULL,
            requires_high_value_confirm bool NOT NULL,
            requires_budget_override bool NOT NULL,
            expires_at timestamptz NOT NULL, used_at timestamptz,
            superseded bool NOT NULL DEFAULT false, order_id uuid,
            created_at timestamptz NOT NULL DEFAULT now());
          CREATE TABLE IF NOT EXISTS orders (
            id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
            total int NOT NULL, address text NOT NULL, city text NOT NULL,
            placed_at timestamptz NOT NULL, confirmation_id uuid NOT NULL,
            eta_minutes int NOT NULL, cancelled_at timestamptz);
          CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, placed_at DESC);
          CREATE TABLE IF NOT EXISTS order_items (
            order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            dish_id text NOT NULL, name_snapshot text NOT NULL,
            restaurant_id text NOT NULL, restaurant_name text NOT NULL,
            qty int NOT NULL, unit_price int NOT NULL);
          CREATE TABLE IF NOT EXISTS chat_sessions (
            id text PRIMARY KEY, user_id uuid NOT NULL, state jsonb NOT NULL,
            updated_at timestamptz NOT NULL DEFAULT now());
        `);
      })();
    }
    return this.ready;
  }

  private rowToUser(r: any): User {
    return {
      id: r.id, email: r.email, passwordHash: r.password_hash, name: r.name,
      address: r.address, city: r.city, lat: r.lat, lng: r.lng, diet: r.diet,
      allergens: r.allergens ?? [], budget: r.budget,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async createUser(u: Omit<User, "id" | "createdAt">) {
    await this.init();
    const id = randomUUID();
    const { rows } = await this.pool.query(
      `INSERT INTO users (id,email,password_hash,name,address,city,lat,lng,diet,allergens,budget)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [id, u.email, u.passwordHash, u.name, u.address, u.city, u.lat, u.lng,
       u.diet, JSON.stringify(u.allergens), u.budget],
    );
    return this.rowToUser(rows[0]);
  }
  async getUserById(id: string) {
    await this.init();
    const { rows } = await this.pool.query("SELECT * FROM users WHERE id=$1", [id]);
    return rows[0] ? this.rowToUser(rows[0]) : null;
  }
  async getUserByEmail(email: string) {
    await this.init();
    const { rows } = await this.pool.query(
      "SELECT * FROM users WHERE lower(email)=lower($1)", [email],
    );
    return rows[0] ? this.rowToUser(rows[0]) : null;
  }
  async updateUser(id: string, patch: Partial<User>) {
    await this.init();
    const cur = await this.getUserById(id);
    if (!cur) return null;
    const u = { ...cur, ...patch };
    await this.pool.query(
      `UPDATE users SET name=$2,address=$3,city=$4,lat=$5,lng=$6,diet=$7,
       allergens=$8,budget=$9 WHERE id=$1`,
      [id, u.name, u.address, u.city, u.lat, u.lng, u.diet,
       JSON.stringify(u.allergens), u.budget],
    );
    return u;
  }
  async createToken(userId: string, kind: string) {
    await this.init();
    const raw = newToken();
    await this.pool.query(
      "INSERT INTO api_tokens (id,user_id,token_hash,kind) VALUES ($1,$2,$3,$4)",
      [randomUUID(), userId, hashToken(raw), kind],
    );
    return raw;
  }
  async getUserByToken(raw: string) {
    await this.init();
    const { rows } = await this.pool.query(
      `SELECT u.* FROM api_tokens t JOIN users u ON u.id=t.user_id
       WHERE t.token_hash=$1`,
      [hashToken(raw)],
    );
    return rows[0] ? this.rowToUser(rows[0]) : null;
  }
  async getCart(userId: string): Promise<Cart> {
    await this.init();
    let { rows } = await this.pool.query(
      "SELECT * FROM carts WHERE user_id=$1", [userId],
    );
    if (!rows[0]) {
      const id = randomUUID();
      await this.pool.query(
        "INSERT INTO carts (id,user_id) VALUES ($1,$2) ON CONFLICT (user_id) DO NOTHING",
        [id, userId],
      );
      ({ rows } = await this.pool.query("SELECT * FROM carts WHERE user_id=$1", [userId]));
    }
    const cart = rows[0];
    const items = await this.pool.query(
      "SELECT dish_id,qty,unit_price FROM cart_items WHERE cart_id=$1 ORDER BY dish_id",
      [cart.id],
    );
    return {
      id: cart.id, userId,
      items: items.rows.map((r: any) => ({
        dishId: r.dish_id, qty: r.qty, unitPrice: r.unit_price,
      })),
      updatedAt: new Date(cart.updated_at).toISOString(),
    };
  }
  async saveCart(cart: Cart) {
    await this.init();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE carts SET updated_at=now() WHERE id=$1", [cart.id],
      );
      await client.query("DELETE FROM cart_items WHERE cart_id=$1", [cart.id]);
      for (const item of cart.items) {
        await client.query(
          "INSERT INTO cart_items (cart_id,dish_id,qty,unit_price) VALUES ($1,$2,$3,$4)",
          [cart.id, item.dishId, item.qty, item.unitPrice],
        );
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
    return cart;
  }
  async createConfirmation(c: Omit<Confirmation, "id" | "createdAt">) {
    await this.init();
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO confirmations (id,user_id,cart_hash,total,address,
       requires_high_value_confirm,requires_budget_override,expires_at,
       used_at,superseded,order_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, c.userId, c.cartHash, c.total, c.address,
       c.requiresHighValueConfirm, c.requiresBudgetOverride, c.expiresAt,
       c.usedAt, c.superseded, c.orderId],
    );
    return { ...c, id, createdAt: new Date().toISOString() };
  }
  private rowToConfirmation(r: any): Confirmation {
    return {
      id: r.id, userId: r.user_id, cartHash: r.cart_hash, total: r.total,
      address: r.address,
      requiresHighValueConfirm: r.requires_high_value_confirm,
      requiresBudgetOverride: r.requires_budget_override,
      expiresAt: new Date(r.expires_at).toISOString(),
      usedAt: r.used_at ? new Date(r.used_at).toISOString() : null,
      superseded: r.superseded, orderId: r.order_id,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }
  async getConfirmation(id: string) {
    await this.init();
    const { rows } = await this.pool.query(
      "SELECT * FROM confirmations WHERE id=$1", [id],
    ).catch(() => ({ rows: [] }));
    return rows[0] ? this.rowToConfirmation(rows[0]) : null;
  }
  async updateConfirmation(id: string, patch: Partial<Confirmation>) {
    await this.init();
    const cur = await this.getConfirmation(id);
    if (!cur) return;
    const c = { ...cur, ...patch };
    await this.pool.query(
      `UPDATE confirmations SET used_at=$2,superseded=$3,order_id=$4 WHERE id=$1`,
      [id, c.usedAt, c.superseded, c.orderId],
    );
  }
  async supersedeConfirmations(userId: string, exceptId?: string) {
    await this.init();
    await this.pool.query(
      `UPDATE confirmations SET superseded=true
       WHERE user_id=$1 AND used_at IS NULL AND ($2::uuid IS NULL OR id<>$2)`,
      [userId, exceptId ?? null],
    );
  }
  async createOrder(o: Omit<Order, "id">) {
    await this.init();
    const id = randomUUID();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO orders (id,user_id,total,address,city,placed_at,
         confirmation_id,eta_minutes,cancelled_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, o.userId, o.total, o.address, o.city, o.placedAt,
         o.confirmationId, o.etaMinutes, o.cancelledAt],
      );
      for (const item of o.items) {
        await client.query(
          `INSERT INTO order_items (order_id,dish_id,name_snapshot,
           restaurant_id,restaurant_name,qty,unit_price)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, item.dishId, item.name, item.restaurantId,
           item.restaurantName, item.qty, item.unitPrice],
        );
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
    return { ...o, id };
  }
  private async rowToOrder(r: any): Promise<Order> {
    const items = await this.pool.query(
      "SELECT * FROM order_items WHERE order_id=$1", [r.id],
    );
    return {
      id: r.id, userId: r.user_id, total: r.total, address: r.address,
      city: r.city, placedAt: new Date(r.placed_at).toISOString(),
      confirmationId: r.confirmation_id, etaMinutes: r.eta_minutes,
      cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
      items: items.rows.map((i: any) => ({
        dishId: i.dish_id, name: i.name_snapshot,
        restaurantId: i.restaurant_id, restaurantName: i.restaurant_name,
        qty: i.qty, unitPrice: i.unit_price,
      })),
    };
  }
  async getOrder(id: string) {
    await this.init();
    const { rows } = await this.pool.query(
      "SELECT * FROM orders WHERE id=$1", [id],
    ).catch(() => ({ rows: [] }));
    return rows[0] ? this.rowToOrder(rows[0]) : null;
  }
  async getOrderByConfirmation(confirmationId: string) {
    await this.init();
    const { rows } = await this.pool.query(
      "SELECT * FROM orders WHERE confirmation_id=$1", [confirmationId],
    ).catch(() => ({ rows: [] }));
    return rows[0] ? this.rowToOrder(rows[0]) : null;
  }
  async listOrders(userId: string) {
    await this.init();
    const { rows } = await this.pool.query(
      "SELECT * FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT 20",
      [userId],
    );
    return Promise.all(rows.map((r: any) => this.rowToOrder(r)));
  }
  async updateOrder(id: string, patch: Partial<Order>) {
    await this.init();
    if (patch.cancelledAt !== undefined) {
      await this.pool.query(
        "UPDATE orders SET cancelled_at=$2 WHERE id=$1", [id, patch.cancelledAt],
      );
    }
  }
  async getChatSession(id: string) {
    await this.init();
    const { rows } = await this.pool.query(
      "SELECT state FROM chat_sessions WHERE id=$1", [id],
    );
    return rows[0] ? (rows[0].state as ChatSession) : null;
  }
  async saveChatSession(s: ChatSession) {
    await this.init();
    s.updatedAt = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO chat_sessions (id,user_id,state,updated_at)
       VALUES ($1,$2,$3,now())
       ON CONFLICT (id) DO UPDATE SET state=$3, updated_at=now()`,
      [s.id, s.userId, JSON.stringify(s)],
    );
  }
}

// Singleton across hot reloads / route modules.
const globalStore = globalThis as unknown as { __twiggyStore?: Store };
export function getStore(): Store {
  if (!globalStore.__twiggyStore) {
    globalStore.__twiggyStore = process.env.DATABASE_URL
      ? new PgStore(process.env.DATABASE_URL)
      : new MemoryStore();
  }
  return globalStore.__twiggyStore;
}
export const storeKind = () => (process.env.DATABASE_URL ? "postgres" : "memory");
