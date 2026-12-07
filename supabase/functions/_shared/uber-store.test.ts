import { test } from "node:test";
import assert from "node:assert/strict";
import { pauseUntil, prepSeconds, readConnection, readPrepMinutes, readStatus } from "./uber-store.ts";

test("a pause ends after the chosen time, or at midnight in South Africa", () => {
  const now = Date.parse("2026-12-07T12:00:00.123Z");
  assert.equal(pauseUntil("30", now), "2026-12-07T12:30:00Z");
  assert.equal(pauseUntil("today", now), "2026-12-07T22:00:00Z");
  // Half past midnight here is still yesterday in UTC.
  assert.equal(pauseUntil("today", Date.parse("2026-12-07T22:30:00Z")), "2026-12-08T22:00:00Z");
  for (const bad of ["", "5", "forever", "constructor"]) assert.equal(pauseUntil(bad, now), null);
});

test("a preparation time is whole minutes, up to Uber's three hours", () => {
  assert.equal(prepSeconds(20), 1200);
  assert.equal(prepSeconds("180"), 10800);
  for (const bad of [0, -5, 181, 2.5, "", "soon", null, undefined]) assert.equal(prepSeconds(bad), null);
});

test("a store's status says why it's closed and whether it can be opened", () => {
  assert.deepEqual(readStatus({ status: "ONLINE" }), { open: true, why: null, canOpen: false, until: null });
  assert.deepEqual(readStatus({ status: "OFFLINE", offline_reason: "PAUSED_BY_RESTAURANT", is_offline_until: "2026-12-07T14:00:00.000Z" }),
    { open: false, why: "Paused by the restaurant", canOpen: true, until: "2026-12-07T14:00:00.000Z" });
  assert.equal(readStatus({ status: "OFFLINE", offline_reason: "OUT_OF_MENU_HOURS" })?.canOpen, false);
  assert.deepEqual(readStatus({ status: "OFFLINE", offline_reason: "something new", is_offline_until: "string" }),
    { open: false, why: "Not taking orders", canOpen: true, until: null });
  assert.deepEqual(readStatus({ status: "OFFLINE", offline_reason: "INVISIBLE", is_offline_until: "2099-12-31T23:59:59Z" }),
    { open: false, why: "Hidden by Uber Eats", canOpen: false, until: null });
  assert.equal(readStatus(null), null);
  assert.equal(readStatus({}), null);
});

test("the usual preparation time comes back in minutes", () => {
  assert.equal(readPrepMinutes({ prep_times: { default_value: 540 } }), 9);
  assert.equal(readPrepMinutes({}), null);
  assert.equal(readPrepMinutes(null), null);
});

test("who handles a store's orders", () => {
  assert.deepEqual(readConnection({ integration_enabled: true, order_manager_client_id: "ours" }, "ours"), { sendsOrders: true, manager: "us", pending: false });
  assert.deepEqual(readConnection({ integration_enabled: false, pos_integration_enabled: true, order_manager_client_id: "lightspeed" }, "ours"), { sendsOrders: false, manager: "other", pending: false });
  assert.deepEqual(readConnection({ pos_integration_enabled: true, is_order_manager: true, is_order_manager_pending: true }, "ours"), { sendsOrders: true, manager: "us", pending: true });
  assert.deepEqual(readConnection({}, null), { sendsOrders: false, manager: "none", pending: false });
});
