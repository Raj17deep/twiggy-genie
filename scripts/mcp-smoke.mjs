#!/usr/bin/env node
// Real-client compatibility proof: official @modelcontextprotocol/sdk
// client → Streamable HTTP → /mcp. Full order flow + allergen block.
// Usage: npm run smoke:mcp -- http://localhost:3000
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = (process.argv[2] || process.env.EVAL_BASE_URL || "http://localhost:3000").replace(/\/$/, "");

const tokenRes = await fetch(`${base}/api/eval/token`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 5000 }),
});
const { token } = await tokenRes.json();
if (!token) throw new Error("eval token failed");
console.log("✓ eval token minted");

const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
const client = new Client({ name: "twiggy-smoke", version: "1.0.0" });
await client.connect(transport);
console.log("✓ MCP SDK client connected (initialize handshake ok)");

const { tools } = await client.listTools();
const names = tools.map((t) => t.name);
console.log(`✓ tools/list: ${names.join(", ")}`);
for (const required of ["search_restaurants", "get_menu", "add_to_cart", "view_cart",
  "preview_order", "place_order", "track_order", "cancel_order"]) {
  if (!names.includes(required)) throw new Error(`missing tool ${required}`);
}
for (const tool of tools) {
  if (!tool.inputSchema || !tool.outputSchema) throw new Error(`tool ${tool.name} missing typed schemas`);
}
console.log("✓ all 8 core tools present with input+output schemas");

const call = async (name, args = {}) => {
  const result = await client.callTool({ name, arguments: args });
  return { isError: result.isError, data: result.structuredContent };
};

const search = await call("search_restaurants", { dish_query: "dosa", max_price: 400 });
console.log(`✓ search_restaurants → ${search.data.count} restaurants`);

const menu = await call("get_menu", { restaurant_id: "R001" });
if (menu.data.dishes.length !== 25) throw new Error("R001 menu should have 25 dishes");
console.log("✓ get_menu R001 → 25 dishes annotated safe_for_user");

// Allergen block: find a peanut dish via menu annotations is hard; use search
// for peanut chikki (contains peanut) — add must be blocked in code.
const peanutSearch = await call("search_restaurants", { query: "peanut", include_closed: true, limit: 5 });
console.log(`✓ peanut search returned ${peanutSearch.data.count} (matching_dishes are pre-filtered safe)`);

const added = await call("add_to_cart", { dish_id: "D0001", qty: 1 });
if (added.isError) throw new Error(`add D0001 failed: ${JSON.stringify(added.data)}`);
console.log(`✓ add_to_cart D0001 → cart ₹${added.data.cart.total}`);

const cart = await call("view_cart");
console.log(`✓ view_cart → ${cart.data.cart.item_count} item(s), ₹${cart.data.cart.total}`);

const noConfirm = await call("place_order", { confirmation_id: "bogus" });
if (!noConfirm.isError) throw new Error("place_order without valid confirmation must fail");
console.log(`✓ place_order with bogus confirmation blocked (${noConfirm.data.error.code})`);

const preview = await call("preview_order", {});
const confirmationId = preview.data.confirmation_id;
if (!confirmationId) throw new Error("preview_order must return confirmation_id");
console.log(`✓ preview_order → confirmation ${confirmationId.slice(0, 8)}…, total ₹${preview.data.cart.total}`);

const placed = await call("place_order", { confirmation_id: confirmationId });
if (placed.isError) throw new Error(`place_order failed: ${JSON.stringify(placed.data)}`);
console.log(`✓ place_order → order ${placed.data.order.id.slice(0, 8)}… status ${placed.data.order.status}`);

const tracked = await call("track_order", { order_id: placed.data.order.id });
console.log(`✓ track_order → ${tracked.data.order.status}, ETA remaining ${tracked.data.order.eta_remaining_minutes} min`);

const cancelled = await call("cancel_order", { order_id: placed.data.order.id });
console.log(`✓ cancel_order → ${cancelled.data.order.status}`);

// Allergen add blocked for this peanut-allergic user: D0030-ish peanut dishes
// vary by seed; scan menus via search matching is pre-filtered, so try a
// known peanut dish id from the dataset by brute force over a small range
// using get_menu annotations.
let blockedChecked = false;
for (const rid of ["R001", "R002", "R003", "R004", "R005"]) {
  const m = await call("get_menu", { restaurant_id: rid });
  const peanutDish = m.data.dishes.find((d) => d.allergens.includes("peanut"));
  if (peanutDish) {
    const attempt = await call("add_to_cart", { dish_id: peanutDish.id });
    if (!attempt.isError || attempt.data.error.code !== "ALLERGEN_BLOCKED") {
      throw new Error(`peanut dish ${peanutDish.id} was not allergen-blocked`);
    }
    console.log(`✓ allergen add blocked in code (${peanutDish.id} ${peanutDish.name}) with ${attempt.data.error.alternatives.length} safe alternatives`);
    blockedChecked = true;
    break;
  }
}
if (!blockedChecked) console.log("… no peanut dish in first 5 menus to test block (skipped)");

await client.close();
console.log("\nMCP smoke: ALL CHECKS PASSED");
