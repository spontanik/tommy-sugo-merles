import { test } from "node:test";
import assert from "node:assert/strict";
import { changesTo, everyDay, hoursOf, itemsIn, itemsOnUber, menuKey, ourMenu, previewKey, priceChange, soldOutUntil, stockChange, theirItems, uberCents, uberMenu } from "./uber-menu.ts";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const say = (value: string) => ({ translations: { en_us: value } });

const cheese = (off: string[] = []) => ({
  id: "g-cheese", name: "Cheese", min: 1, max: 1,
  modifiers: [{ id: "m-std", name: "Standard", price: 0, selected: true }, { id: "m-vegan", name: "Vegan", price: 40, selected: false }].filter((m) => !off.includes(m.id)),
});
const extras = { id: "g-extra", name: "Extra meat", min: 0, max: null, modifiers: [{ id: "m-bacon", name: "Bacon", price: 30, selected: false }, { id: "m-mince", name: "Mince", price: 30, selected: false }] };

// deno-lint-ignore no-explicit-any
const row = (id: string, changes: any = {}) => ({
  id, brand: "tommy", section: "pizza", name: id, description: "", price: 100, image_url: null, sort_order: 1,
  is_hidden: false, is_orderable: true, yoco_listed: true, yoco_options: [{ id: "v-" + id, label: "Large", price: 100, groups: [] }], ...changes,
});
const sections = [
  { brand: "merles", key: "schnitz", title: "Schnitz", sort_order: 1, is_hidden: false },
  { brand: "tommy", key: "wraps", title: "Wraps", sort_order: 2, is_hidden: false },
  { brand: "tommy", key: "pizza", title: "Pizza", sort_order: 1, is_hidden: false },
  { brand: "tommy", key: "coffee", title: "Coffee", sort_order: 3, is_hidden: true },
];
const rows = [
  row("Veggie", { sort_order: 2, price: 140, yoco_options: [{ id: "v-veg", label: "Large", price: 140, groups: [cheese(["m-vegan"])] }] }),
  row("Margherita", { description: "Tomato  and basil", price: 125, yoco_options: [{ id: "v-marg", label: "Large", price: 125, groups: [cheese(), extras] }] }),
  row("Shawarma", { section: "wraps", yoco_options: [{ id: "v-bowl", label: "Bowl", price: 150, groups: [] }, { id: "v-pita", label: "Pita", price: 145, groups: [] }] }),
  row("Latte", { section: "coffee" }),
  row("Secret", { is_hidden: true }),
  row("California", { yoco_listed: false, yoco_options: null }),
  row("Pizza box", { is_orderable: false }),
  row("Run out", { price: null, yoco_options: null }),
  row("Roll", { brand: "merles", section: "schnitz" }),
];
const skus = new Map<string, string | null>([["v-marg", "PZ2001"], ["v-veg", "PZ2003"], ["v-bowl", "SH4001"], ["v-pita", "SH4002"], ["v-Roll", "SR001"]]);
const ours = (markup = 0) => ourMenu(rows, sections, skus, markup).categories;

const HOURS = [{ day_of_week: "monday", time_periods: [{ start_time: "10:00", end_time: "20:00" }] }];
// A menu somebody typed in on Uber, before we published anything.
const typedIn = {
  menus: [{ id: "m", title: say("All day"), service_availability: HOURS, category_ids: ["c"] }],
  categories: [{ id: "c", title: say("Food"), entities: [{ type: "ITEM", id: "u1" }, { type: "ITEM", id: "u2" }, { type: "ITEM", id: "u3" }] }, { id: "unused", entities: [{ type: "ITEM", id: "u4" }] }],
  items: [
    { id: "u1", title: say("MARGHERITA!"), description: say("Old words"), price_info: { price: 13900 }, image_url: "https://uber.example/marg.jpg", tax_info: { vat_rate_percentage: 15, tax_rate: null } },
    { id: "u2", title: say("The green one"), external_data: "pz2003", price_info: { price: 14000 }, tax_info: { vat_rate_percentage: 15 }, suspension_info: { suspension: { suspend_until: NOW / 1000 + 3600, reason: "Out" } }, dish_info: { classifications: { alcoholic_items: 0 } } },
    { id: "u3", title: say("Calzone"), price_info: { price: 9900 }, tax_info: { vat_rate_percentage: 0 } },
    { id: "u4", title: say("Not on the menu"), price_info: { price: 100 } },
  ],
  modifier_groups: [],
};

test("the menu is what can be ordered on the website, in menu order, with reasons for the rest", () => {
  const { categories, skipped } = ourMenu(rows, sections, skus, 0);
  assert.deepEqual(categories.map((c) => [c.id, c.items.map((i) => i.name)]), [
    ["tommy-pizza", ["Margherita", "Veggie"]], ["tommy-wraps", ["Shawarma (Bowl)", "Shawarma (Pita)"]], ["merles-schnitz", ["Roll"]],
  ]);
  assert.deepEqual(Object.fromEntries(skipped.map((s) => [s.name, s.why])), {
    Latte: "Its section is hidden", Secret: "Hidden on the menu", California: "Not linked to Yoco",
    "Pizza box": "Can't be ordered online", "Run out": "Unavailable in Yoco, or has no price",
  });
});

test("each kind of an item has its own id, code and price", () => {
  const [bowl, pita] = ours()[1].items;
  assert.deepEqual([bowl.id, bowl.sku, bowl.cents], ["Shawarma-SH4001", "SH4001", 15000]);
  assert.deepEqual([pita.id, pita.sku, pita.cents], ["Shawarma-SH4002", "SH4002", 14500]);
  // Two kinds with the same code, or none, still get an id each.
  const twins = ourMenu([rows[2]], sections, new Map([["v-bowl", "X1"], ["v-pita", "X1"]]), 0).categories[0].items;
  assert.equal(new Set(twins.map((i) => i.id)).size, 2);
});

test("prices are ours to the cent, and a markup rounds to a whole rand", () => {
  assert.equal(uberCents("125.50", 0), 12550);
  assert.equal(uberCents(125, 15), 14400);
  assert.equal(uberCents(0, 15), 0);
  const [marg] = ours(10)[0].items;
  assert.equal(marg.cents, 13800);
  assert.equal(marg.groups[1].options[0].cents, 3300);
});

test("an item's own Uber price goes out as typed, without the markup", () => {
  const priced = rows.map((r) => ["Margherita", "Shawarma"].includes(r.name) ? { ...r, uber_price: r.name === "Margherita" ? "139.90" : 170 } : r);
  const { categories, ownPrice } = ourMenu(priced, sections, skus, 10);
  const [marg, veggie] = categories[0].items;
  assert.equal(marg.cents, 13990);
  assert.equal(marg.groups[1].options[0].cents, 3300); // its choices still follow the markup
  assert.equal(veggie.cents, 15400);
  assert.deepEqual(categories[1].items.map((i) => i.cents), [17000, 17000]); // every kind of it
  assert.deepEqual(ownPrice, [{ name: "Margherita", cents: 13990, from: "item" }, { name: "Shawarma (Bowl)", cents: 17000, from: "item" }, { name: "Shawarma (Pita)", cents: 17000, from: "item" }]);
  // Blank is no price of its own, with or without the column. Neither changes what was published before.
  for (const uber_price of [null, undefined]) assert.deepEqual(ourMenu(rows.map((r) => ({ ...r, uber_price })), sections, skus, 10).categories, ours(10));
  // An item with no Yoco item behind it.
  assert.equal(ourMenu([row("Dip", { yoco_options: null, uber_price: 20 })], sections, skus, 50).categories[0].items[0].cents, 2000);
});

test("a product's own Uber price sets just its size, and wins over the item's", () => {
  const priced = rows.map((r) => r.name === "Shawarma" ? { ...r, uber_price: 170 } : r);
  const { categories, ownPrice } = ourMenu(priced, sections, skus, 10, new Map([["SH4002", 160], ["PZ2001", 139]]));
  assert.equal(categories[0].items.find((i) => i.sku === "PZ2001")!.cents, 13900);
  assert.equal(categories[0].items.find((i) => i.sku === "PZ2003")!.cents, 15400); // the rest follow the markup
  assert.deepEqual(categories[1].items.map((i) => [i.sku, i.cents]), [["SH4001", 17000], ["SH4002", 16000]]);
  assert.deepEqual(ownPrice.map((o) => [o.name, o.from]), [["Margherita", "product"], ["Shawarma (Bowl)", "item"], ["Shawarma (Pita)", "product"]]);
});

test("an upload holds together: every id it points at is in it, once", () => {
  const menu = uberMenu(ours(), typedIn, HOURS, "Tommy Sugo", NOW);
  // deno-lint-ignore no-explicit-any
  const ids = (l: any[]) => l.map((x) => x.id);
  const items = ids(menu.items), groups = ids(menu.modifier_groups), cats = ids(menu.categories);
  for (const l of [items, groups, cats]) assert.equal(new Set(l).size, l.length);
  for (const c of menu.menus[0].category_ids) assert.ok(cats.includes(c));
  for (const c of menu.categories) for (const e of c.entities) assert.ok(items.includes(e.id));
  for (const i of menu.items) for (const g of i.modifier_group_ids?.ids ?? []) assert.ok(groups.includes(g));
  for (const g of menu.modifier_groups) for (const o of g.modifier_options) assert.ok(items.includes(o.id));
  for (const i of menu.items) {
    assert.ok(Number.isInteger(i.price_info.price));
    assert.ok(!/[/;]/.test(i.id));
  }
});

test("the same group with different choices becomes a second group", () => {
  const menu = uberMenu(ours(), null, HOURS, "x", NOW);
  // deno-lint-ignore no-explicit-any
  const of = (id: string) => menu.modifier_groups.find((g: any) => g.id === id).modifier_options.length;
  assert.equal(of("g-cheese"), 2);
  assert.equal(of("g-cheese-v2"), 1);
});

test("a group's limits and what's ticked to start with", () => {
  const menu = uberMenu(ours(), null, HOURS, "x", NOW);
  // deno-lint-ignore no-explicit-any
  const by = (l: any[], id: string) => l.find((x) => x.id === id);
  assert.deepEqual(by(menu.modifier_groups, "g-cheese").quantity_info.quantity, { min_permitted: 1, max_permitted: 1 });
  assert.deepEqual(by(menu.modifier_groups, "g-extra").quantity_info.quantity, { min_permitted: 0, max_permitted: 2 });
  assert.equal(by(menu.items, "m-std").quantity_info.quantity.default_quantity, 1);
  assert.equal(by(menu.items, "m-vegan").quantity_info.quantity.default_quantity, 0);
});

test("photos, VAT, sold out, language and hours are carried over from Uber", () => {
  const menu = uberMenu(ours(), typedIn, HOURS, "Tommy Sugo", NOW);
  // deno-lint-ignore no-explicit-any
  const item = (id: string) => menu.items.find((i: any) => i.id === id);
  assert.equal(item("Margherita").image_url, "https://uber.example/marg.jpg");
  assert.deepEqual(item("Margherita").tax_info, { vat_rate_percentage: 15 });
  assert.deepEqual(item("Margherita").title, say("Margherita"));
  assert.equal(item("Veggie").suspension_info.suspension.reason, "Out");
  assert.ok(item("Veggie").dish_info);
  // A new item gets the rate most of the menu has.
  assert.deepEqual(item("Roll").tax_info, { vat_rate_percentage: 15 });
  assert.deepEqual(menu.menus[0].service_availability, HOURS);
  // A suspension that's over isn't carried on.
  const later = uberMenu(ours(), typedIn, HOURS, "x", NOW + 7200000);
  // deno-lint-ignore no-explicit-any
  assert.equal(later.items.find((i: any) => i.id === "Veggie").suspension_info, undefined);
});

test("an option marked sold out on Uber stays sold out", () => {
  const before = uberMenu(ours(), null, HOURS, "x", NOW);
  // deno-lint-ignore no-explicit-any
  before.items.find((i: any) => i.id === "m-bacon").suspension_info = { suspension: { suspend_until: NOW / 1000 + 60 } };
  const after = uberMenu(ours(), before, HOURS, "x", NOW);
  // deno-lint-ignore no-explicit-any
  assert.ok(after.items.find((i: any) => i.id === "m-bacon").suspension_info);
});

test("changes: matched by code or name, with what's new, gone and different", () => {
  const c = changesTo(ours(), typedIn, NOW);
  assert.deepEqual(c.removed, [{ name: "Calzone", cents: 9900 }]);
  assert.deepEqual(c.added.map((a) => a.name), ["Shawarma (Bowl)", "Shawarma (Pita)", "Roll"]);
  assert.deepEqual(c.changed, [
    { name: "Margherita", was: "MARGHERITA!", price: [13900, 12500], description: true, choices: true },
    { name: "Veggie", was: "The green one", price: null, description: false, choices: true },
  ]);
  assert.deepEqual(c.soldOut, ["Veggie"]);
  assert.ok(!c.noPhoto.includes("Margherita") && c.noPhoto.includes("Veggie"));
});

test("after an upload there's nothing left to change", () => {
  const menu = uberMenu(ours(15), typedIn, HOURS, "x", NOW);
  const c = changesTo(ours(15), menu, NOW);
  assert.deepEqual([c.added, c.removed, c.changed, c.unchanged], [[], [], [], itemsIn(ours()).length]);
  // And a later rename keeps its photo, because the id is the same.
  const renamed = ourMenu(rows.map((r) => r.name === "Margherita" ? { ...r, name: "The Queen" } : r), sections, skus, 15).categories;
  // deno-lint-ignore no-explicit-any
  assert.equal(uberMenu(renamed, menu, HOURS, "x", NOW).items.find((i: any) => i.id === "Margherita").image_url, "https://uber.example/marg.jpg");
});

test("a store with no menu: everything is new", () => {
  for (const none of [null, {}, { menus: [], items: [] }]) {
    assert.equal(changesTo(ours(), none, NOW).added.length, 5);
    assert.equal(hoursOf(none), null);
    assert.deepEqual(theirItems(none), []);
  }
});

test("hours: the store's menus are joined, however Uber spells it", () => {
  const menu = { menus: [
    { service_availability: [{ day_of_week: "monday", time_periods: [{ start_time: "12:00", end_time: "15:00" }] }] },
    { service_availablity: [{ day_of_week: "monday", time_periods: [{ start_time: "09:00", end_time: "13:00" }, { start_time: "18:00", end_time: "21:00" }] }, { day_of_week: "sunday", time_periods: [{ start_time: "10:00", end_time: "14:00" }] }] },
  ] };
  assert.deepEqual(hoursOf(menu), [
    { day_of_week: "monday", time_periods: [{ start_time: "09:00", end_time: "15:00" }, { start_time: "18:00", end_time: "21:00" }] },
    { day_of_week: "sunday", time_periods: [{ start_time: "10:00", end_time: "14:00" }] },
  ]);
});

test("hours typed in: every day, and Uber's one-hour minimum", () => {
  assert.equal(everyDay("11:00", "20:30").length, 7);
  for (const [a, b] of [["11:00", "11:30"], ["20:00", "02:00"], ["", "20:00"], ["9:00", "20:00"], ["10:00", "24:00"]]) assert.throws(() => everyDay(a, b));
});

test("the keys change when the menu does", async () => {
  assert.equal(await menuKey(ours()), await menuKey(ours()));
  assert.notEqual(await menuKey(ours()), await menuKey(ours(5)));
  const c = changesTo(ours(), typedIn, NOW);
  assert.notEqual(await previewKey(ours(), c, HOURS), await previewKey(ours(), changesTo(ours(), null, NOW), HOURS));
});

test("the order Uber lists its menu in doesn't matter", async () => {
  const list = ["b", "a", "c", "d"].map((id) => ({ id, title: say(id === "d" ? "a" : id), price_info: { price: 1000 } }));
  const menu = (cats: string[][]) => ({
    menus: [{ id: "m", category_ids: cats.map((_, i) => "c" + cats[i][0]) }],
    categories: cats.map((ids) => ({ id: "c" + ids[0], entities: ids.map((id) => ({ id, type: "ITEM" })) })),
    items: list, modifier_groups: [],
  });
  const one = changesTo(ours(), menu([["b", "a"], ["c", "d"]]), NOW), two = changesTo(ours(), menu([["c", "d"], ["b", "a"]]), NOW);
  assert.equal(one.removed.length, 4);
  assert.equal(await previewKey(ours(), one, HOURS), await previewKey(ours(), two, HOURS));
});

test("one item at a time: our price beside Uber's, and what's sold out", () => {
  const onUber = uberMenu(ours(), null, HOURS, "Menu", NOW);
  // deno-lint-ignore no-explicit-any
  const marg = onUber.items.find((i: any) => i.external_data === "PZ2001");
  marg.price_info.price = 11000;
  marg.suspension_info = { suspension: { suspend_until: NOW / 1000 + 3600 } };
  onUber.items.push({ id: "typed-in", title: say("Garlic bread"), price_info: { price: 4500 } });
  onUber.categories[0].entities.push({ type: "ITEM", id: "typed-in" });

  const items = itemsOnUber(ours(), onUber, NOW);
  assert.deepEqual(items.find((i) => i.id === marg.id), { id: marg.id, name: "Margherita", cents: 11000, ours: 12500, soldOut: true });
  // Typed in on Uber, so there's no price of ours for it.
  assert.deepEqual(items.find((i) => i.id === "typed-in"), { id: "typed-in", name: "Garlic bread", cents: 4500, ours: null, soldOut: false });
  // An hour later the suspension has lapsed.
  assert.equal(itemsOnUber(ours(), onUber, NOW + 2 * 3600000).find((i) => i.id === marg.id)?.soldOut, false);
});

test("sold out lasts until three the next morning in South Africa", () => {
  const at = (iso: string) => new Date(soldOutUntil(Date.parse(iso)) * 1000).toISOString();
  assert.equal(at("2026-12-11T12:00:00+02:00"), "2026-12-12T01:00:00.000Z");
  assert.equal(at("2026-12-11T23:30:00+02:00"), "2026-12-12T01:00:00.000Z");
  // After midnight it's still tonight's service: back at three this morning.
  assert.equal(at("2026-12-12T01:00:00+02:00"), "2026-12-12T01:00:00.000Z");
  assert.equal(at("2026-12-12T03:00:00+02:00"), "2026-12-13T01:00:00.000Z");
});

test("what's sent for one item: only its price, or only whether it's on sale", () => {
  assert.deepEqual(priceChange(12500), { price_info: { price: 12500, overrides: [] } });
  assert.deepEqual(stockChange(true, NOW), { suspension_info: { suspension: { suspend_until: soldOutUntil(NOW), reason: "Sold out" }, overrides: [] } });
  assert.equal(stockChange(false, NOW).suspension_info.suspension.suspend_until, 0);
});
