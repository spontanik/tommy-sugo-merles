import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelItem } from "./channel-items.ts";
import {
  importProducts,
  isProductCode,
  menuCheck,
  nextCode,
  type Product,
  xeroItemRow,
  type YocoRow,
} from "./menu-check.ts";

const xeroRaw = (code: string, name: string, price: number, account = "200", extra = {}) => ({
  ItemID: "id-" + code, Code: code, Name: name, Description: name, IsSold: true,
  SalesDetails: { UnitPrice: price, AccountCode: account, TaxType: "NONE" }, UpdatedDateUTC: "/Date(1760000000000+0000)/", ...extra,
});

const yoco = (over: Partial<YocoRow>): YocoRow => ({
  brand: "tommy", yoco_id: "y1", kind: "variant", item_id: "i1", sku: null, name: "Item", option_label: null,
  category: null, price: 10, is_available: true, is_deleted: false, ...over,
});

test("reads a Xero item, whichever case its fields are in", () => {
  const row = xeroItemRow(xeroRaw("PZ2001", "Pizza - Margarita Large", 125));
  assert.equal(row?.code, "PZ2001");
  assert.equal(row?.sales_price, 125);
  assert.equal(row?.sales_account, "200");
  assert.equal(row?.xero_updated_at, new Date(1760000000000).toISOString());
  assert.equal(xeroItemRow({ code: "CD6010", itemID: "x", salesDetails: { unitPrice: "25" } })?.sales_price, 25);
  assert.equal(xeroItemRow({ Name: "No code" }), null);
});

test("knows which Xero codes are things on a menu", () => {
  assert.equal(isProductCode("PZ2001"), true);
  assert.equal(isProductCode("PZ2000"), false); // the category's catch-all
  assert.equal(isProductCode("OT8051"), false); // tips
  assert.equal(isProductCode("MM001"), false);
});

test("suggests the next free code in a category", () => {
  assert.equal(nextCode("PZ2", ["PZ2001", "PZ2033", "PZ2500", "CD6010"]), "PZ2501");
  assert.equal(nextCode("OT8", ["OT8020"]), "OT8021");
  assert.equal(nextCode("MS1", []), "MS1001");
  assert.equal(nextCode("bad", []), null);
});

test("fills the product list from Xero, taking price, size and brand from the Yoco variant with that SKU", () => {
  const xero = [
    xeroRaw("PZ2001", "Pizza - Margarita Large", 125),
    xeroRaw("PZ2002", "Pizza - Margarita Medium", 90),
    xeroRaw("CD6010", "Coke", 25, "231"),
    xeroRaw("PZ2000", "Pizza Sales", 0),
    xeroRaw("OT8051", "Tips", 0, "260"),
  ].map((r) => xeroItemRow(r)!);
  const rows = [
    yoco({ yoco_id: "v-l", sku: "PZ2001", name: "Pizza Margherita", option_label: "Large", category: "PIZZA", price: 125 }),
    yoco({ yoco_id: "v-l", brand: "merles", sku: "PZ2001", name: "Pizza Margherita", option_label: "Large", category: "PIZZA", price: 125 }),
    yoco({ yoco_id: "v-m", sku: "PZ2002", name: "Pizza Margherita", option_label: "Medium", category: "PIZZA", price: 125 }),
    yoco({ yoco_id: "v-c", sku: "CD6010", name: "Coke", category: "COLD DRINKS", price: 25 }),
  ];
  const products = importProducts(xero, rows);
  assert.deepEqual(products.map((p) => p.sku), ["PZ2001", "PZ2002", "CD6010"]);
  const medium = products.find((p) => p.sku === "PZ2002")!;
  assert.equal(medium.price, 125); // what Yoco charges today, not Xero's R90
  assert.equal(medium.family, "Pizza Margherita");
  assert.equal(medium.option_label, "Medium");
  assert.equal(medium.brand, "tommy");
  assert.equal(products.find((p) => p.sku === "CD6010")!.brand, null); // both brands sell drinks
});

test("a Merle's Yoco item without a Xero code is left for the admin to add", () => {
  const products = importProducts([], [yoco({ yoco_id: "s", name: "Schnitz Roll", category: "MERLE'S SCHNITZ", price: 85 })]);
  assert.equal(products.length, 0);
});

const product = (over: Partial<Product>): Product => ({
  sku: "PZ2001", brand: "tommy", name: "Pizza - Margarita Large", family: "Pizza Margherita", option_label: "Large", kind: "item",
  category: "PIZZA", xero_account: "200", price: 125, description: "", is_active: true, ...over,
});

const channel = (over: Partial<ChannelItem>): ChannelItem => ({
  id: 1, channel: "uber_eats", brand: "tommy", store_id: "s1", item_id: "u1", code: null, name: "Margherita", price: 130, sku: null, ...over,
});

test("a product that matches everywhere has no issues", () => {
  const { rows } = menuCheck(
    [product({})],
    [xeroItemRow(xeroRaw("PZ2001", "Pizza - Margarita Large", 125))!],
    [yoco({ sku: "PZ2001", name: "Pizza Margherita", option_label: "Large", price: 125 })],
    [channel({ code: "PZ2001", price: 125 })],
    { xero: true, yoco: true },
  );
  assert.deepEqual(rows[0].issues, []);
});

test("flags what's missing or different in each system", () => {
  const { rows, extra } = menuCheck(
    [product({}), product({ sku: "PZ2002", option_label: "Medium", name: "Pizza - Margarita Medium", price: 90 })],
    [xeroItemRow(xeroRaw("PZ2001", "Margarita", 130, "203"))!, xeroItemRow(xeroRaw("CD6010", "Coke", 25, "231"))!],
    [
      yoco({ yoco_id: "a", sku: "PZ2002", name: "Pizza Margherita", option_label: "Medium", price: 125 }),
      yoco({ yoco_id: "b", sku: null, name: "Schnitz Roll", category: "MERLE'S SCHNITZ" }),
    ],
    [],
    { xero: true, yoco: true },
  );
  const large = rows.find((r) => r.sku === "PZ2001")!.issues.map((i) => `${i.system}:${i.level}`);
  assert.deepEqual(large, ["xero:differs", "xero:differs", "xero:differs", "yoco:missing"]);
  const medium = rows.find((r) => r.sku === "PZ2002")!.issues;
  assert.ok(medium.some((i) => i.system === "xero" && i.level === "missing"));
  assert.ok(medium.some((i) => i.system === "yoco" && i.text === "R125 in Yoco, R90 here."));
  assert.deepEqual(extra.xero.map((x) => x.code), ["CD6010"]);
  assert.deepEqual(extra.yoco.map((y) => y.name), ["Schnitz Roll"]);
});

test("a system that isn't connected isn't checked", () => {
  const { rows, extra } = menuCheck([product({})], [], [], [], { xero: false, yoco: true });
  assert.deepEqual(rows[0].issues.map((i) => i.system), ["yoco"]);
  assert.deepEqual(extra.xero, []);
});

test("delivery menus: matched by code or by link, and only a lower price needs attention", () => {
  const check = (items: ChannelItem[]) => menuCheck([product({})], [], [], items, { xero: false, yoco: false });
  assert.deepEqual(check([]).rows[0].issues, []);
  const byCode = check([channel({ code: "PZ2001" })]);
  assert.deepEqual(byCode.rows[0].uber_eats.map((c) => c.id), [1]);
  assert.deepEqual(byCode.rows[0].issues, [{ system: "uber_eats", level: "note", text: "Margherita: R130 on Uber Eats, R125 here." }]);
  const linked = check([channel({ id: 2, channel: "mr_d", sku: "PZ2001", price: 110 })]);
  assert.deepEqual(linked.rows[0].issues, [{ system: "mr_d", level: "differs", text: "Margherita: R110 on Mr D, less than R125 here." }]);
  // Uber items whose price is in their choices have none of their own.
  assert.deepEqual(check([channel({ code: "PZ2001", price: 0 })]).rows[0].issues, []);
});

test("delivery items that aren't linked come with a suggestion", () => {
  const { rows, extra } = menuCheck([product({})], [], [], [channel({ code: "XX1" }), channel({ id: 2, item_id: "u2", name: "Prawn", price: 260 })], { xero: false, yoco: false });
  assert.deepEqual(rows[0].uber_eats, []);
  assert.deepEqual(extra.uber_eats.map((c) => [c.name, c.suggestion]), [["Margherita", "PZ2001"], ["Prawn", null]]);
  assert.deepEqual(extra.mr_d, []);
});

test("Yoco is compared with the till price when a product has its own", () => {
  const product = { sku: "PZ2001", brand: "tommy", name: "Margherita", family: null, option_label: null, kind: "item" as const, category: null,
    xero_account: null, price: 125, till_price: 130, description: "", is_active: true };
  const yoco = { brand: "tommy", yoco_id: "y1", kind: "variant", item_id: "i", sku: "PZ2001", name: "Margherita", option_label: null, category: null,
    price: 125, is_available: true, is_deleted: false };
  const [row] = menuCheck([product], [], [yoco], [], { xero: false, yoco: true }).rows;
  assert.ok(row.issues.some((i) => i.system === "yoco" && i.text === "R125 in Yoco, R130 here for the till."));
});

test("Uber Eats is held to the product's own Uber price, higher or lower", () => {
  const product = { sku: "PZ2001", brand: "tommy", name: "Margherita", family: null, option_label: null, kind: "item" as const, category: null,
    xero_account: null, price: 125, uber_price: 150, description: "", is_active: true };
  const on = (price: number) => [{ channel: "uber_eats", store_id: "s", item_id: "i", sku: "PZ2001", name: "Margherita", price } as unknown as ChannelItem];
  const issues = (price: number) => menuCheck([product], [], [], on(price), { xero: false, yoco: false }).rows[0].issues.filter((i) => i.system === "uber_eats");
  assert.equal(issues(150).length, 0);
  assert.equal(issues(160)[0].text, "Margherita: R160 on Uber Eats, R150 set here for Uber Eats.");
  // With the store's name, and each item's, when two on one store carry the product's code.
  const two = [{ ...on(215)[0], name: "Double" }, { ...on(119)[0], item_id: "j" }];
  const named = menuCheck([product], [], [], two, { xero: false, yoco: false }, new Map([["s", "Test Store"]])).rows[0].issues.filter((i) => i.system === "uber_eats");
  assert.deepEqual(named.map((i) => i.text), ["Test Store, Double: R215 on Uber Eats, R150 set here for Uber Eats.", "Test Store, Margherita: R119 on Uber Eats, R150 set here for Uber Eats."]);
  assert.equal(issues(140)[0].level, "differs");
});
