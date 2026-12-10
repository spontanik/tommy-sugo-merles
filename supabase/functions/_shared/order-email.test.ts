import assert from "node:assert/strict";
import { test } from "node:test";
import { orderEmail, type OrderEmail } from "./order-email.ts";

const order = (over: Partial<OrderEmail>): OrderEmail => ({
  brands: ["merles"], shop: "Merle's", number: 1042, name: "Sam", code: "4827",
  place: "The kitchen, 3 Armadale Street, Woodstock, Cape Town", map: "https://maps.app.goo.gl/x", link: "https://merles.mmmunch.com/order.html?t=abc",
  lines: [{ name: "Schnitz Roll", qty: 2, unit_price: 85 }, { name: "Coke 300ml", qty: 1, unit_price: 30.5 }], total: 200.5, ...over,
});

test("a Merle's order has Merle's logo and talks schnitz", () => {
  const { subject, html, text } = orderEmail(order({}));
  assert.equal(subject, "Merle's order #1042: your collection code is 4827");
  assert.ok(html.includes("images/email/merles-logo.png") && !html.includes("tommy-seal.png"));
  assert.ok(html.includes("Holy schnitz, Sam. We&#39;ve got your order."));
  assert.ok(text.startsWith("Holy schnitz, Sam. We've got your order."));
});

test("a Tommy Sugo order has Tommy's seal and talks pizza", () => {
  const { html, text } = orderEmail(order({ brands: ["tommy"], shop: "Tommy Sugo" }));
  assert.ok(html.includes("images/email/tommy-seal.png") && !html.includes("merles-logo.png"));
  assert.ok(text.startsWith("Pizza my heart, Sam."));
  assert.ok(!/schnitz/i.test(text.split("\n").slice(0, 2).join(" ")));
});

test("an order from both kitchens shows both logos, in the order's own order", () => {
  const { html } = orderEmail(order({ brands: ["tommy", "merles"], shop: "Tommy Sugo & Merle's" }));
  assert.ok(html.indexOf("tommy-seal.png") > 0 && html.indexOf("tommy-seal.png") < html.indexOf("merles-logo.png"));
  assert.ok(html.includes("And pizza."));
});

test("every email says it came from mmmunch.com", () => {
  for (const brands of [["merles"], ["tommy"], ["tommy", "merles"], ["somewhere-new"]]) {
    const { html, text } = orderEmail(order({ brands }));
    assert.ok(html.includes('href="https://www.mmmunch.com"') && html.includes("a collaboration of goodness"));
    assert.ok(text.includes("mmmunch.com, a collaboration of goodness"));
  }
});

test("the code, the pickup place and pin, the items and the total are all there", () => {
  const { html, text } = orderEmail(order({}));
  for (const part of ["4827", "The kitchen, 3 Armadale Street", "https://maps.app.goo.gl/x", "order.html?t=abc", "2 × Schnitz Roll", "R170", "R30.50", "R200.50"]) {
    assert.ok(html.includes(part), part);
    assert.ok(text.includes(part), part);
  }
});

test("a pickup with no pin has no map link, and names can't break the page", () => {
  const { html, text } = orderEmail(order({ map: null, place: "The truck <at> the market", name: "<b>Sam</b>" }));
  assert.ok(!html.includes("Get directions") && !text.includes("Directions:"));
  assert.ok(orderEmail(order({})).html.includes("Get directions on the map"));
  assert.ok(html.includes("The truck &lt;at&gt; the market") && !html.includes("<b>Sam</b>"));
});

test("every email invites the customer to book either brand for an event", () => {
  for (const [brands, party] of [[["merles"], "Your party. Our schnitz."], [["tommy"], "Your event, fed."], [["tommy", "merles"], "And pizza."]] as const) {
    const { html, text } = orderEmail(order({ brands: [...brands] }));
    assert.ok(html.includes(party) && text.includes(party));
    assert.ok(html.includes('href="https://www.mmmunch.com/events.html"') && text.includes("https://www.mmmunch.com/events.html"));
    assert.ok(html.includes("Book Tommy Sugo, Merle&#39;s or both for your event."));
  }
});

test("filled areas don't rely on CSS alone, and the address is our own link", () => {
  const { html } = orderEmail(order({}));
  // The shorthand is what gets dropped on the way; bgcolor survives.
  assert.ok(!/[";]background:/.test(html));
  assert.equal(html.match(/bgcolor="#000000"/g)?.length, 3); // directions, events, the closing band
  assert.ok(html.includes('bgcolor="#f2f2f2"'));
  assert.ok(html.includes('<a href="https://maps.app.goo.gl/x" style="color:#000000;text-decoration:none">The kitchen, 3 Armadale Street'));
});
