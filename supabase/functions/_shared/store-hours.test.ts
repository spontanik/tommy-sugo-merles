import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanHours, closedMessage, shopClosedMessage, uberHours, whenOpens, withHours } from "./store-hours.ts";

test("hours keep the open days, in order, and leave closed days out", () => {
  assert.deepEqual(cleanHours({ sunday: ["10:00", "15:00"], monday: null, tuesday: ["11:00", "21:00"], extra: ["01:00", "02:00"] }),
    { tuesday: ["11:00", "21:00"], sunday: ["10:00", "15:00"] });
});

test("hours Uber Eats wouldn't take are refused", () => {
  for (const bad of [null, [], "11-21", {}, { monday: null }, { monday: ["11:00"] }, { monday: ["9:00", "17:00"] },
    { monday: ["24:00", "23:00"] }, { monday: ["21:00", "11:00"] }, { monday: ["11:00", "11:59"] }]) {
    assert.throws(() => cleanHours(bad), Error, JSON.stringify(bad));
  }
  assert.deepEqual(cleanHours({ friday: ["11:00", "12:00"] }), { friday: ["11:00", "12:00"] });
});

test("hours become a menu's service_availability, on every menu and nothing else", () => {
  const hours = { monday: ["11:00", "21:00"], saturday: ["09:00", "13:00"] } as const;
  assert.deepEqual(uberHours({ ...hours }), [
    { day_of_week: "monday", time_periods: [{ start_time: "11:00", end_time: "21:00" }] },
    { day_of_week: "saturday", time_periods: [{ start_time: "09:00", end_time: "13:00" }] },
  ]);
  const menu = { menus: [{ id: "a", service_availablity: [{ day_of_week: "sunday", time_periods: [] }], category_ids: ["c"] }], items: [{ id: "i" }] };
  const out = withHours(menu, { ...hours });
  assert.deepEqual(out.items, menu.items);
  assert.equal(out.menus[0].service_availablity, undefined);
  assert.deepEqual(out.menus[0].category_ids, ["c"]);
  assert.equal(out.menus[0].service_availability.length, 2);
});

test("when a brand opens again reads naturally, in South African time", () => {
  const now = Date.parse("2026-12-09T20:30:00Z"); // Wednesday 22:30 here
  assert.equal(whenOpens("2026-12-09T21:00:00Z", now), "today at 23:00");
  assert.equal(whenOpens("2026-12-10T09:00:00Z", now), "tomorrow at 11:00");
  // Half past midnight here is already Thursday.
  assert.equal(whenOpens("2026-12-10T09:00:00Z", Date.parse("2026-12-09T22:30:00Z")), "today at 11:00");
  assert.equal(whenOpens("2026-12-12T07:30:00Z", now), "on Saturday at 09:30");
  assert.equal(whenOpens("2026-12-17T09:00:00Z", now), "on Thursday 17 December at 11:00");
});

test("the checkout names each closed brand in the order, and when it opens", () => {
  const now = Date.parse("2026-12-09T20:30:00Z");
  const rows = [{ brand: "tommy", open: false, opens_at: "2026-12-10T09:00:00Z" }, { brand: "merles", open: true, opens_at: null }];
  const names = { tommy: "Tommy Sugo", merles: "Merle's" };
  assert.equal(closedMessage(rows, ["merles"], names, now), null);
  assert.equal(closedMessage(rows, ["merles", "tommy"], names, now), "Tommy Sugo isn't taking online orders right now. We open again tomorrow at 11:00.");
  assert.equal(closedMessage([{ brand: "merles", open: false, opens_at: null }], ["merles"], names, now), "Merle's isn't taking online orders right now.");
});

test("the checkout refuses the Shop while its switch is off, or can't be read", () => {
  assert.equal(shopClosedMessage([{ shop_open: true }, { shop_open: true }]), null);
  assert.equal(shopClosedMessage([{ shop_open: false }, { shop_open: false }]), "The Shop isn't taking orders yet.");
  assert.equal(shopClosedMessage([{}]), "The Shop isn't taking orders yet.");
  assert.equal(shopClosedMessage([]), "The Shop isn't taking orders yet.");
});
