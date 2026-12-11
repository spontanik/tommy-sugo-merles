import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGroups, checkUpdate, choiceGroups, choicesBlocked, itemFromSize, itemLike, itemUpdate, itemWithGroups, planPrices } from "./yoco-prices.ts";

const v = (yoco_id: string, sku: string | null, price: number | null, more = {}) =>
  ({ yoco_id, item_id: "item-" + yoco_id, name: "Thing " + yoco_id, option_label: null, sku, price, is_deleted: false, ...more });
const p = (sku: string, price: number | null, more = {}) => ({ sku, name: sku, kind: "item", price, till_price: null, is_active: true, ...more });

test("the till price wins over the website price, and only differences are sent", () => {
  const { changes, problems } = planPrices(
    [p("A", 100), p("B", 50, { till_price: 55 }), p("C", 20), p("D", 30, { is_active: false }), p("E", 0, { kind: "part" }), p("F", null)],
    [v("1", "A", 100), v("2", "B", 50), v("3", "C", 25), v("3", "C", 25, { item_id: "dup-brand-copy" }), v("4", "D", 1), v("5", "E", 9), v("6", "F", 1)],
  );
  assert.deepEqual(changes.map((c) => [c.sku, c.from, c.to]), [["B", 50, 55], ["C", 25, 20]]);
  assert.equal(problems.length, 0);
});

test("two Yoco sizes sharing a SKU aren't sent, and say why", () => {
  const { changes, problems } = planPrices([p("SR001", 119)], [v("1", "SR001", 125), v("2", "SR001", 150), v("3", "SR001", 85, { is_deleted: true })]);
  assert.equal(changes.length, 0);
  assert.match(problems[0].text, /2 Yoco items or sizes share/);
});

const yocoItem = () => ({
  id: "item", name: "Schnitz Roll", brand_id: "brand-1", description: null, type: "product", category_id: "cat", images: [], taxes: [{ id: "vat" }],
  default_price: { amount: 12500, currency: "ZAR" }, default_barcode: null, default_cost_price: null, default_duration: null,
  location_availability: { is_available_at_all_locations: true, included_location_ids: [], excluded_location_ids: [] },
  modifier_groups: [{ id: "g1", ordinal: 1, name: "Sauce", modifiers: [{ id: "m" }] }],
  options: [{ id: "o", name: "Size", values: [{ name: "Single" }, { name: "Double" }] }],
  price_overrides: [], stock_tracking: "none",
  variants: [
    { id: "v1", sku: "SR1", price: { amount: 12500, currency: "ZAR" }, is_enabled: true, selected_options: [{ name: "Size", value: "Single" }], modifier_groups: [], price_overrides: [], location_availability: null },
    { id: "v2", sku: "SR2", price: { amount: 15000, currency: "ZAR" }, is_enabled: true, selected_options: [{ name: "Size", value: "Double" }], modifier_groups: [], price_overrides: [], location_availability: null },
  ],
});

test("the item goes back whole, with only the chosen size's price changed", () => {
  const body = itemUpdate(yocoItem(), new Map([["v2", 14000]]));
  assert.deepEqual(body.variants.map((x: { id: string; price: { amount: number } }) => [x.id, x.price.amount]), [["v1", 12500], ["v2", 14000]]);
  assert.equal(body.default_price.amount, 12500);
  assert.deepEqual(body.modifier_groups, [{ id: "g1", ordinal: 1 }]);
  assert.deepEqual(body.tax_ids, ["vat"]);
  assert.equal(body.brand_id, "brand-1");
  assert.deepEqual(body.options[0].values, [{ name: "Single" }, { name: "Double" }]);
});

test("with one size, the item's own price moves too", () => {
  const item = { ...yocoItem(), options: [], variants: [yocoItem().variants[0]] };
  assert.equal(itemUpdate(item, new Map([["v1", 11900]])).default_price.amount, 11900);
});

test("items that can't be sent back exactly aren't touched", () => {
  const cases = [
    { ...yocoItem(), price_overrides: [{ id: "x" }] },
    { ...yocoItem(), stock_tracking: "variant" },
    { ...yocoItem(), images: [{ id: "a" }, { id: "b" }] },
  ];
  for (const c of cases) assert.throws(() => itemUpdate(c, new Map([["v1", 1]])));
  assert.throws(() => itemUpdate(yocoItem(), new Map([["gone", 1]])));
});

test("after sending, anything other than the price changing is caught", () => {
  const before = yocoItem();
  const after = yocoItem();
  after.variants[1].price.amount = 14000;
  assert.equal(checkUpdate(before, after, new Map([["v2", 14000]])), null);
  assert.match(checkUpdate(before, yocoItem(), new Map([["v2", 14000]]))!, /didn't keep/);
  const lost = { ...after, variants: [after.variants[0]] };
  assert.match(checkUpdate(before, lost, new Map([["v2", 14000]]))!, /more than the price/);
});

test("a size becomes an item of its own, with the item's brand, category, taxes and choices", () => {
  const made = itemFromSize(yocoItem(), "v2");
  assert.deepEqual([made.name, made.brand_id, made.category_id, made.tax_ids, made.modifier_groups, made.options, made.variants, made.default_price.amount],
    ["Double Schnitz Roll", "brand-1", "cat", ["vat"], [{ id: "g1", ordinal: 1 }], [], [], 15000]);
  assert.throws(() => itemFromSize(yocoItem(), "nope"), /isn't on the item/);
});

test("a size deleted in the latest copy of Yoco doesn't count, even if an older copy has it", () => {
  const { problems } = planPrices([p("SR001", 125)], [v("1", "SR001", 125), v("2", "SR001", 85, { is_deleted: true }), v("2", "SR001", 85, { item_id: "old-copy" })]);
  assert.equal(problems.length, 0);
});

test("a new item like another, with its own name and price", () => {
  const made = itemLike(yocoItem(), "Schnitz Roll", 12500);
  assert.deepEqual([made.name, made.brand_id, made.category_id, made.tax_ids, made.variants, made.stock_tracking, made.default_price],
    ["Schnitz Roll", "brand-1", "cat", ["vat"], [], "none", { amount: 12500, currency: "ZAR" }]);
  assert.throws(() => itemLike(yocoItem(), " ", 100), /name/);
});

const accountGroups = () => [
  { id: "g3", name: "Drink", min_selections: 0, max_selections: null, modifiers: [{ name: "Coke", ordinal: 1 }, { name: "Water", ordinal: 0 }] },
  { id: "g1", name: "Sauce", min_selections: 1, max_selections: 1, modifiers: [{ name: "Peri-mayo", ordinal: 0 }] },
  { id: "g2", name: "Add-ons", modifiers: [] },
];

test("the picker lists every group, the item's own ticked and first", () => {
  const groups = choiceGroups(yocoItem(), accountGroups());
  assert.deepEqual(groups.map((g) => [g.id, g.on]), [["g1", true], ["g2", false], ["g3", false]]);
  assert.deepEqual(groups[2], { id: "g3", name: "Drink", min: 0, max: null, options: ["Water", "Coke"], on: false });
});

test("adding a group sends the item back whole, with the new group after the ones it had", () => {
  const body = itemWithGroups(yocoItem(), ["g3", "g1", "g3"]);
  assert.deepEqual(body.modifier_groups, [{ id: "g1", ordinal: 0 }, { id: "g3", ordinal: 1 }]);
  assert.deepEqual(body.variants.map((x: { id: string; price: { amount: number } }) => [x.id, x.price.amount]), [["v1", 12500], ["v2", 15000]]);
  assert.deepEqual(itemWithGroups(yocoItem(), []).modifier_groups, []);
});

test("an item that can't be sent back whole says why, and its choices stay in Yoco", () => {
  assert.equal(choicesBlocked(yocoItem()), null);
  assert.match(choicesBlocked({ ...yocoItem(), stock_tracking: "simple" })!, /counts its stock/);
  assert.throws(() => itemWithGroups({ ...yocoItem(), stock_tracking: "simple" }, ["g1"]), /counts its stock/);
});

test("the check after saving choices wants exactly those groups and nothing else moved", () => {
  const after = { ...yocoItem(), modifier_groups: [{ id: "g1", ordinal: 0 }, { id: "g3", ordinal: 1 }] };
  assert.equal(checkGroups(yocoItem(), after, ["g3", "g1"]), null);
  assert.match(checkGroups(yocoItem(), after, ["g1"])!, /didn't keep the choices/);
  assert.match(checkGroups(yocoItem(), { ...after, name: "Other" }, ["g1", "g3"])!, /more than the choices/);
  const cheaper = { ...after, variants: after.variants.map((x) => ({ ...x, price: { amount: 1, currency: "ZAR" } })) };
  assert.match(checkGroups(yocoItem(), cheaper, ["g1", "g3"])!, /changed a price/);
});
