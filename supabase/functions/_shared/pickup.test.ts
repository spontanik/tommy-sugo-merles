import { test } from "node:test";
import assert from "node:assert/strict";
import { KITCHEN_MAP, KITCHEN_PICKUP, pickupOf } from "./pickup.ts";

test("an order with no place named collects from the kitchen, with its map pin", () => {
  assert.deepEqual(pickupOf(null), { place: KITCHEN_PICKUP, map: KITCHEN_MAP });
  assert.deepEqual(pickupOf("  "), { place: KITCHEN_PICKUP, map: KITCHEN_MAP });
});

test("the kitchen's older wording is replaced by today's address", () => {
  assert.deepEqual(pickupOf("The kitchen, 6-3 Armadale Street, Woodstock"), { place: KITCHEN_PICKUP, map: KITCHEN_MAP });
  assert.deepEqual(pickupOf("The dark kitchen, Woodstock"), { place: KITCHEN_PICKUP, map: KITCHEN_MAP });
});

test("anywhere else is kept as it was named, without the kitchen's pin", () => {
  assert.deepEqual(pickupOf("The truck at its next event"), { place: "The truck at its next event", map: null });
});
