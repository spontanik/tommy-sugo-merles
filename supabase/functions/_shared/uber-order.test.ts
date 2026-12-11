import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { ACCEPT_MS, itemCodes, readEvent, readOrder, signatureMatches, stateOf } from "./uber-order.ts";

const gross = (rand: number) => ({ gross: { amount_e5: rand * 100000, currency_code: "ZAR" } });

// Shaped like the example in Uber's order reference.
const order = (changes: object = {}) => ({
  id: "bd1ed236-ee79-11ed-a05b-0242ac12a003",
  display_id: "2A003",
  state: "OFFERED",
  store: { id: "store-1234" },
  customers: [{ name: { display_name: "Lerato M" }, is_primary_customer: true, contact: { phone: { number: "+27 11 000 0000" } } }],
  carts: [{
    items: [
      {
        id: "pizza", cart_item_id: "c1", title: "Margherita Large", external_data: "pz2001", quantity: { amount: 2 },
        customer_request: { allergy: { allergens: ["PEANUTS", "TREE_NUTS"], instructions: "Very  severe" }, special_instructions: "Well done" },
        selected_modifier_groups: [{
          title: "Extras",
          selected_items: [
            { title: "Bacon", cart_item_id: "m1", quantity: { amount: 2 },
              selected_modifier_groups: [{ selected_items: [{ title: "Crispy", cart_item_id: "m2", quantity: { amount: 1 } }] }] },
          ],
          removed_items: [{ title: "Basil" }],
        }],
      },
      { id: "SC1001", cart_item_id: "c2", title: "Schnitz Roll", quantity: { amount: 1 } },
      { id: "x", cart_item_id: "c3", title: "Mystery special", quantity: { amount: 1 } },
    ],
    special_instructions: "Ring the bell",
    include_single_use_items: true,
  }],
  payment: { payment_detail: { item_charges: {
    total: gross(430),
    price_breakdown: [
      { cart_item_id: "c1", total: gross(240) }, { cart_item_id: "m1", total: gross(40) }, { cart_item_id: "m2", total: gross(0) },
      { cart_item_id: "c2", total: gross(100) }, { cart_item_id: "c3", total: gross(50) },
    ],
  } } },
  created_time: "2026-12-07T12:00:00.123456+0200",
  ...changes,
});
const rows = [
  { yoco_id: "v-marg", sku: "PZ2001" },
  { yoco_id: "v-roll", sku: "SC1001" },
];

test("a signature made with the client secret is accepted, and nothing else", async () => {
  const raw = '{"event_id":"é"}';
  const good = createHmac("sha256", "secret").update(raw).digest("hex");
  assert.equal(await signatureMatches("secret", raw, good), true);
  assert.equal(await signatureMatches("secret", raw + " ", good), false);
  assert.equal(await signatureMatches("other", raw, good), false);
  assert.equal(await signatureMatches("secret", raw, ""), false);
  assert.equal(await signatureMatches("secret", raw, null), false);
});

test("an event gives the order's id, with the one in the address as a second try", () => {
  const body = {
    event_id: "a7a26ff2-e851-45b6-9634-d595f45458b7", event_type: "orders.notification",
    resource_href: "https://api.uber.com/v1/delivery/order/1676a555-1a6f-4d49-be91-c9bb8f94af49?x=1",
    meta: { user_id: "a169451c-8525-4352-b8ca-070dd449a1a5", resource_id: "4d5215ed-38bb-48ed-879a-fdb9ca58522f" },
  };
  assert.deepEqual(readEvent(body), {
    id: body.event_id, type: "orders.notification", storeId: body.meta.user_id,
    orderIds: ["4d5215ed-38bb-48ed-879a-fdb9ca58522f", "1676a555-1a6f-4d49-be91-c9bb8f94af49"],
  });
  assert.deepEqual(readEvent({ ...body, meta: { resource_id: "../../x" }, resource_href: "" })?.orderIds, []);
  assert.equal(readEvent({ event_type: "orders.notification" }), null);
  assert.equal(readEvent(null), null);
});

test("an order becomes ours: options, allergies, prices and codes", () => {
  const o = readOrder(order(), "tommy", rows);
  assert.deepEqual(itemCodes(order()), ["PZ2001", "PIZZA", "SC1001", "X"]);
  assert.equal(o.ref, "2A003");
  assert.equal(o.customerName, "Lerato M");
  assert.equal(o.note, "Ring the bell · Include cutlery");
  assert.equal(o.total, 430);
  const [pizza, roll, mystery] = o.lines;
  assert.equal(pizza.name, "Margherita Large · 2× Bacon, Crispy, NO Basil");
  assert.equal(pizza.note, "ALLERGY: peanuts, tree nuts. Very severe · Well done");
  assert.deepEqual([pizza.sku, pizza.variant_id, pizza.qty, pizza.unit_price], ["PZ2001", "v-marg", 2, 140]);
  assert.deepEqual([roll.sku, roll.variant_id], ["SC1001", "v-roll"]);
  // An item with no matching code still reaches the kitchen.
  assert.deepEqual([mystery.name, mystery.sku, mystery.variant_id, mystery.unit_price], ["Mystery special", null, null, 50]);
});

test("when an item's price already includes its options, they aren't counted twice", () => {
  const o = order();
  o.payment.payment_detail.item_charges.total = gross(390);
  assert.equal(readOrder(o, "tommy", rows).lines[0].unit_price, 120);
});

test("every item gets the brand whose store it is", () => {
  assert.deepEqual(readOrder(order(), "merles", rows).lines.map((l) => l.brand), ["merles", "merles", "merles"]);
});

test("times: the accept deadline, and when an order placed for later is wanted", () => {
  const o = readOrder(order({ scheduled_order_target_delivery_time_range: { start_time: "2026-12-07T18:30:00+0200" } }), "tommy", rows);
  assert.equal(o.createdAt, "2026-12-07T10:00:00.123Z");
  assert.equal(Date.parse(o.acceptBy) - Date.parse(o.createdAt), ACCEPT_MS);
  assert.equal(o.dueAt, "2026-12-07T16:30:00.000Z");
  assert.equal(readOrder(order(), "tommy", rows).dueAt, null);
});

test("an order with nothing to cook, or no id, is refused", () => {
  assert.throws(() => readOrder(order({ carts: [] }), "tommy", rows), /no items/);
  assert.throws(() => readOrder(order({ id: "" }), "tommy", rows), /no id/);
});

test("Uber's states", () => {
  assert.deepEqual(["CREATED", "OFFERED", "ACCEPTED", "HANDED_OFF", "SUCCEEDED", "FAILED", undefined].map((state) => stateOf({ state })),
    ["offered", "offered", "accepted", "over", "over", "failed", "offered"]);
});

test("a request for the menu again is read, though it's shaped differently", () => {
  // Uber's own example.
  const body = {
    event_type: "store.menu_refresh_request", partner_store_id: "123456",
    resource_href: "https://api.uber.com/v1/eats/stores/66f60075-a9c8-4ef7-9f4a-c7867f448905",
    store_id: "66f60075-a9c8-4ef7-9f4a-c7867f448905",
    webhook_meta: { client_id: "_ZIpOrYYqMTBOFy3-ig_pdeRtBosx1DZ", webhook_msg_timestamp: 1622813397, webhook_msg_uuid: "b2340f4c-6dd7-4d65-a9bc-016631a2a13a" },
  };
  const event = readEvent(body);
  assert.equal(event?.id, "b2340f4c-6dd7-4d65-a9bc-016631a2a13a");
  assert.equal(event?.type, "store.menu_refresh_request");
  assert.equal(event?.storeId, "66f60075-a9c8-4ef7-9f4a-c7867f448905");
  assert.equal(readEvent({ ...body, webhook_meta: {} }), null);
});
