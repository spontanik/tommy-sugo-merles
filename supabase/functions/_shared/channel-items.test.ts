import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMenuText, suggestProduct } from "./channel-items.ts";

test("reads a typed menu, one item and price per line", () => {
  const { items, problems } = parseMenuText("Margherita Large R140\n\n  Veggie\t160.50 \r\nCoke 330ml - R25\nCake truffles, 5, 100\nHawaiian (no ham) | 170,00");
  assert.deepEqual(problems, []);
  assert.deepEqual(items.map((i) => [i.item_id, i.name, i.price]), [
    ["margherita large", "Margherita Large", 140],
    ["veggie", "Veggie", 160.5],
    ["coke 330ml", "Coke 330ml", 25],
    ["cake truffles, 5", "Cake truffles, 5", 100],
    ["hawaiian (no ham)", "Hawaiian (no ham)", 170],
  ]);
});

test("says which line it can't read", () => {
  const { items, problems } = parseMenuText("Margherita\nR50\nVeggie 160\nveggie 170");
  assert.deepEqual(items.map((i) => i.name), ["Veggie"]);
  assert.deepEqual(problems, ["No name and price in “Margherita”.", "No name and price in “R50”.", "“veggie” is there twice."]);
  assert.equal(parseMenuText("a 1\n".repeat(301)).problems.length, 1);
});

const p = (sku: string, name: string, price: number, over = {}) => ({ sku, brand: "tommy", name, family: null, kind: "item", price, is_active: true, ...over });
const PRODUCTS = [
  p("PZ2013", "Pizza - Hawain Large", 170, { family: "Pizza Hawaiian" }), p("PZ2014", "Pizza - Hawain Medium", 120, { family: "Pizza Hawaiian" }),
  p("PZ2019", "Pizza - Tasty Wasty Large", 230, { family: "Pizza Tasty Wastie" }), p("PZ2026", "Pizza - Cha Cha Large", 180),
  p("PZ2025", "Pizza - Cha Cha Medium", 125), p("OT8006", "Brownies", 40), p("CD6010", "Coke", 25, { brand: null }),
  p("PZ2500", "Pizza - Box", 10, { kind: "extra" }),
];

test("suggests the product an item probably is", () => {
  const of = (name: string, price: number, brand = "tommy") => suggestProduct({ name, price, brand }, PRODUCTS);
  assert.equal(of("Hawaiin", 160), "PZ2013");
  assert.equal(of("Hawaiian", 115), "PZ2014"); // the nearer price
  assert.equal(of("Wastie", 290), "PZ2019");
  assert.equal(of("Cha Cha", 170), "PZ2026");
  assert.equal(of("Coke", 30, "merles"), "CD6010");
  assert.equal(of("Prawn", 260), null);
  assert.equal(of("Hawaiin", 160, "merles"), null); // the other brand's
  assert.equal(of("Box", 10), null); // only ever added to something
});
