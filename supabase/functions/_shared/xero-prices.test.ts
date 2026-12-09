import { test } from "node:test";
import assert from "node:assert/strict";
import { canWriteItems, checkXero, planXero, xeroUpdate } from "./xero-prices.ts";

const x = (code: string, price: number | null, more = {}) => ({
  code, xero_id: "id-" + code, name: "Item " + code, description: "d", sales_price: price, sales_account: "200", tax_type: "NONE",
  is_sold: true, xero_updated_at: null, ...more,
});
const p = (sku: string, price: number | null, more = {}) => ({ sku, name: sku, kind: "item", price, is_active: true, ...more });

test("only items whose Xero price differs are sent, at the product's price", () => {
  const { changes, problems } = planXero(
    [p("A", 125), p("B", 90), p("C", 10, { is_active: false }), p("D", 0, { kind: "part" }), p("E", null), p("F", 5), p("G", 5)],
    [x("A", 90), x("B", 90), x("C", 1), x("D", 3), x("E", 1), x("G", null, { is_sold: false })],
  );
  assert.deepEqual(changes, [{ sku: "A", name: "Item A", from: 90, to: 125 }]);
  assert.deepEqual(problems.map((q) => q.sku), ["F", "G"]);
});

test("the sales details go back whole with the new price", () => {
  assert.deepEqual(xeroUpdate(x("A", 90), 125), { ItemID: "id-A", Code: "A", SalesDetails: { UnitPrice: 125, AccountCode: "200", TaxType: "NONE" } });
  assert.deepEqual(xeroUpdate(x("A", 90, { sales_account: null, tax_type: null }), 1).SalesDetails, { UnitPrice: 1 });
});

test("after sending, a missing price or another change is caught", () => {
  const sent = new Map([["A", 125], ["B", 50], ["C", 7]]);
  const out = checkXero([x("A", 90), x("B", 40), x("C", 6)], [x("A", 125), x("B", 40), x("C", 7, { sales_account: "201" })], sent);
  assert.equal(out.has("A"), false);
  assert.match(out.get("B")!, /didn't keep/);
  assert.match(out.get("C")!, /more than the price/);
});

test("writing needs the full settings scope", () => {
  assert.equal(canWriteItems("offline_access accounting.settings.read"), false);
  assert.equal(canWriteItems("offline_access accounting.settings"), true);
});
