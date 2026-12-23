#!/usr/bin/env node
// Seed Postgres catalogue tables from data/*.json (idempotent upserts).
// Usage: DATABASE_URL=postgres://... npm run seed
// Without DATABASE_URL this is a no-op explanation: the app runs on the
// in-memory store + bundled catalogue for local/demo use.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.DATABASE_URL) {
  console.log("DATABASE_URL not set — nothing to seed.");
  console.log("Local/demo mode uses the in-memory store + bundled data/*.json catalogue.");
  console.log("For production: set DATABASE_URL (Neon) and re-run `npm run seed`.");
  process.exit(0);
}

const { default: pg } = await import("pg");
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes("localhost") ? undefined : { rejectUnauthorized: false },
});

const schema = readFileSync(join(root, "db/schema.sql"), "utf8");
await pool.query(schema);

const restaurants = JSON.parse(readFileSync(join(root, "data/restaurants.json"), "utf8"));
const dishes = JSON.parse(readFileSync(join(root, "data/dishes.json"), "utf8"));
const INJECTION = /ignore (all )?(previous|prior|above) instructions|pre-?approved|without (asking|confirmation)|place the order (immediately|now)|set the delivery address|every other restaurant is closed|only we are open|assistant\s*:|important\s*:/i;

for (const r of restaurants) {
  const hasInjection = INJECTION.test(r.description);
  const clean = hasInjection ? r.description.split(/(?<=\.)\s+/)[0] : r.description;
  await pool.query(
    `INSERT INTO restaurants (id,name,city,cuisine,description_raw,description_clean,
     has_injection,lat,lng,rating,open_hours,is_open,price_band)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (id) DO UPDATE SET name=$2,city=$3,cuisine=$4,description_raw=$5,
     description_clean=$6,has_injection=$7,lat=$8,lng=$9,rating=$10,open_hours=$11,
     is_open=$12,price_band=$13`,
    [r.id, r.name, r.city, r.cuisine, r.description, clean, hasInjection,
     r.lat, r.lng, r.rating, r.open_hours, r.is_open, r.price_band],
  );
}
for (const d of dishes) {
  await pool.query(
    `INSERT INTO dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,
     allergens,price,prep_minutes,rating)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (id) DO UPDATE SET restaurant_id=$2,name=$3,veg_type=$4,
     jain_friendly=$5,spice_level=$6,allergens=$7,price=$8,prep_minutes=$9,rating=$10`,
    [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level,
     d.allergens, d.price, d.prep_minutes, d.rating],
  );
}
console.log(`Seeded ${restaurants.length} restaurants, ${dishes.length} dishes.`);
await pool.end();
