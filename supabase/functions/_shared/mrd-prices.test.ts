import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMenuText } from "./channel-items.ts";
import { mrdChecklist, mrdPriceList, mrdWant } from "./mrd-prices.ts";

const p = (sku: string, price: number | null, more = {}) => ({ sku, brand: "tommy", name: "Item " + sku, kind: "item", price, mrd_price: null, is_active: true, ...more });

test("Mr D's price is its own, or the price plus the markup in whole rands", () => {
  assert.equal(mrdWant({ price: 125, mrd_price: null }, 0), 125);
  assert.equal(mrdWant({ price: 125, mrd_price: null }, 15), 144);
  assert.equal(mrdWant({ price: 125, mrd_price: 150 }, 15), 150);
  assert.equal(mrdWant({ price: null, mrd_price: null }, 15), null);
});

test("the checklist covers the brand's and shared products, and says what to change", () => {
  const products = [p("A", 100), p("B", 50, { mrd_price: 60 }), p("C", 20, { brand: null }), p("D", 10, { brand: "merles" }),
    p("E", 5, { is_active: false }), p("F", 0, { kind: "part" }), p("G", null)];
  const items = [
    { id: 1, name: "A on Mr D", price: 110, sku: "A" },
    { id: 2, name: "Bee", price: 60, sku: null, code: "B" },
    { id: 3, name: "Something else", price: 9, sku: null },
  ];
  const { rows, loose } = mrdChecklist(products, items, "tommy", 10);
  assert.deepEqual(rows.map((r) => [r.sku, r.want, r.status]), [["A", 110, "same"], ["B", 60, "same"], ["C", 22, "missing"]]);
  assert.deepEqual(loose.map((l) => l.name), ["Something else"]);
  assert.equal(mrdChecklist(products, items, "tommy", 0).rows[0].status, "change");
});

test("the price list reads back into the Mr D menu box, keeping Mr D's names", () => {
  const { rows } = mrdChecklist([p("A", 100), p("C", 19.5, { brand: null })], [{ id: 1, name: "A on Mr D", price: 90, sku: "A" }], "tommy", 0);
  const text = mrdPriceList(rows);
  assert.equal(text, "A on Mr D R100\nItem C R19.50");
  assert.deepEqual(parseMenuText(text), { items: [{ item_id: "a on mr d", name: "A on Mr D", price: 100 }, { item_id: "item c", name: "Item C", price: 19.5 }], problems: [] });
});
