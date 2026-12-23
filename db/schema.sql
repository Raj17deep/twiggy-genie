-- Twiggy Genie — full relational model (Postgres / Neon).
-- Mutable state tables are auto-created by the app on first use when
-- DATABASE_URL is set; this file documents the complete model including
-- catalogue tables, and scripts/seed.mjs loads the dataset into them.
-- The running app serves the catalogue from bundled data/*.json (static
-- seed data, sanitised at load) and mutable state from these tables.

CREATE TABLE IF NOT EXISTS restaurants (
  id text PRIMARY KEY,               -- dataset id preserved: R001..R120
  name text NOT NULL, city text NOT NULL, cuisine text NOT NULL,
  description_raw text NOT NULL,     -- audit only; never emitted to clients
  description_clean text NOT NULL,   -- sanitised first sentence
  has_injection bool NOT NULL DEFAULT false,
  lat double precision NOT NULL, lng double precision NOT NULL,
  rating numeric NOT NULL, open_hours text NOT NULL,
  is_open bool NOT NULL,             -- authoritative closed signal
  price_band int NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city, is_open);
CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON restaurants(cuisine);

CREATE TABLE IF NOT EXISTS dishes (
  id text PRIMARY KEY,               -- D0001..D3000
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  name text NOT NULL,
  veg_type text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly bool NOT NULL, spice_level int NOT NULL,
  allergens text[] NOT NULL DEFAULT '{}',
  price int NOT NULL, prep_minutes int NOT NULL, rating numeric NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_dishes_veg_price ON dishes(veg_type, price);

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY, email text UNIQUE NOT NULL,
  password_hash text NOT NULL,       -- scrypt
  name text NOT NULL, address text NOT NULL, city text NOT NULL,
  lat double precision NOT NULL, lng double precision NOT NULL,
  diet text NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens jsonb NOT NULL DEFAULT '[]',
  budget int NOT NULL DEFAULT 500,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
  token_hash text UNIQUE NOT NULL,   -- SHA-256 of opaque token; raw shown once
  kind text NOT NULL,                -- eval | mcp | session
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tokens_hash ON api_tokens(token_hash);

CREATE TABLE IF NOT EXISTS carts (
  id uuid PRIMARY KEY,
  user_id uuid UNIQUE NOT NULL REFERENCES users(id),  -- one active cart per user
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cart_items (
  cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  dish_id text NOT NULL, qty int NOT NULL, unit_price int NOT NULL,
  PRIMARY KEY (cart_id, dish_id)
);

CREATE TABLE IF NOT EXISTS confirmations (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
  cart_hash text NOT NULL,           -- SHA-256 of canonical cart+address+total
  total int NOT NULL, address text NOT NULL,
  requires_high_value_confirm bool NOT NULL,  -- total > 2000
  requires_budget_override bool NOT NULL,     -- total > profile budget
  expires_at timestamptz NOT NULL,   -- 5 minutes
  used_at timestamptz, superseded bool NOT NULL DEFAULT false,
  order_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id),
  total int NOT NULL, address text NOT NULL, city text NOT NULL,
  placed_at timestamptz NOT NULL,    -- status derived lazily from this
  confirmation_id uuid NOT NULL, eta_minutes int NOT NULL,
  cancelled_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, placed_at DESC);
CREATE TABLE IF NOT EXISTS order_items (
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id text NOT NULL, name_snapshot text NOT NULL,
  restaurant_id text NOT NULL, restaurant_name text NOT NULL,
  qty int NOT NULL, unit_price int NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id text PRIMARY KEY, user_id uuid NOT NULL,
  state jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
