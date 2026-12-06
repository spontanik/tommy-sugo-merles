import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanRef, cleanText, KitchenError, priceQuickAdd } from "./kitchen.ts";

const base = { id: "base", name: "Base", min: 1, max: 1, off: false, modifiers: [
  { id: "std", name: "Standard", price: 0, selected: true }, { id: "gf", name: "Gluten Free", price: 40, selected: false }] };
const meat = { id: "meat", name: "Extra meat", min: 0, max: 2, off: false, modifiers: [
  { id: "b", name: "Bacon", price: 30, selected: false }, { id: "c", name: "Chorizo", price: 30, selected: false }, { id: "s", name: "Salami", price: 30, selected: false }] };
const fixed = { id: "part", name: "Combo: Schnitz", min: 1, max: 1, off: true, modifiers: [{ id: "sch", name: "Schnitz", price: 0, selected: true }] };

const row = (extra: object) => ({ yoco_id: "v", kind: "variant", sku: "PZ2001", name: "Margherita", option_label: null, price: "125.00", is_available: true, modifier_groups: [], ...extra });
const rows = [
  row({ yoco_id: "pizza-l", option_label: "Large", modifier_groups: [base, meat] }),
  row({ yoco_id: "combo", sku: "SC001", name: "Schnitz and Chips", price: 95, modifier_groups: [fixed] }),
  row({ yoco_id: "off", name: "Brownie", is_available: false }),
  row({ yoco_id: "mod-row", kind: "modifier", name: "Bacon" }),
];
const refused = (fn: () => unknown, match: RegExp) => assert.throws(fn, (e: Error) => e instanceof KitchenError && match.test(e.message));

test("prices variants and options from the catalogue, and names the line like a website order", () => {
  const { lines, totalCents } = priceQuickAdd([{ variantId: "pizza-l", qty: 2, modifierIds: ["gf", "b"] }], rows, "tommy");
  assert.equal(totalCents, 2 * (12500 + 4000 + 3000));
  assert.deepEqual(lines[0], {
    position: 0, brand: "tommy", kind: "catalogue", item_id: null, sku: "PZ2001", name: "Margherita · Large, Gluten Free, Bacon",
    qty: 2, unit_price: 195, variant_id: "pizza-l", modifier_ids: ["gf", "b"],
  });
});

test("the assumed choice isn't spelled out", () => {
  const { lines } = priceQuickAdd([{ variantId: "pizza-l", qty: 1, modifierIds: ["std"] }], rows, "tommy");
  assert.equal(lines[0].name, "Margherita · Large");
});

test("a combo's fixed parts are taken without asking", () => {
  const { lines, totalCents } = priceQuickAdd([{ variantId: "combo", qty: 1 }], rows, "merles");
  assert.equal(totalCents, 9500);
  assert.equal(lines[0].name, "Schnitz and Chips");
  assert.deepEqual(lines[0].modifier_ids, ["sch"]);
  assert.equal(lines[0].brand, "merles");
});

test("a required choice has to be made, and a group can't take too many", () => {
  refused(() => priceQuickAdd([{ variantId: "pizza-l", qty: 1 }], rows, "tommy"), /choice for Base/);
  refused(() => priceQuickAdd([{ variantId: "pizza-l", qty: 1, modifierIds: ["std", "b", "c", "s"] }], rows, "tommy"), /choice for Extra meat/);
});

test("refuses unknown, switched-off and modifier rows, odd quantities and empty orders", () => {
  refused(() => priceQuickAdd([{ variantId: "nope", qty: 1 }], rows, "tommy"), /isn't in Yoco/);
  refused(() => priceQuickAdd([{ variantId: "mod-row", qty: 1 }], rows, "tommy"), /isn't in Yoco/);
  refused(() => priceQuickAdd([{ variantId: "off", qty: 1 }], rows, "tommy"), /switched off/);
  refused(() => priceQuickAdd([{ variantId: "pizza-l", qty: 1, modifierIds: ["std", "zz"] }], rows, "tommy"), /options have changed/);
  refused(() => priceQuickAdd([{ variantId: "combo", qty: 0 }], rows, "tommy"), /up to 20/);
  refused(() => priceQuickAdd([{ variantId: "combo", qty: 1.5 }], rows, "tommy"), /up to 20/);
  refused(() => priceQuickAdd([], rows, "tommy"), /at least one/);
});

test("cleans the platform's order number and free text", () => {
  assert.equal(cleanRef("  #4F2A1 "), "4F2A1");
  assert.equal(cleanRef("MRD  1234-5"), "MRD 1234-5");
  refused(() => cleanRef("   "), /order number/);
  refused(() => cleanRef("<script>"), /characters/);
  assert.equal(cleanText("  no   onions  ", 300), "no onions");
  assert.equal(cleanText("   ", 300), null);
  assert.equal(cleanText("abcdef", 3), "abc");
});
