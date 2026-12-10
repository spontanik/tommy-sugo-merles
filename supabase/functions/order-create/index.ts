// Called by the checkout on a brand page. Public, so nothing from the request is trusted: prices come from the database.
// Deploy with verify_jwt off. Saves the order as awaiting payment, reserves its counted shop items, and returns the
// Yoco Checkout payment page. The reservation holds until the order is paid, cancelled, or left unpaid for
// UNPAID_MINUTES. Because each call costs a checkout and a reservation, callers are limited (see ORDER_LIMITS).
// A signed-in customer sends their session as the Authorization bearer, and the order is linked to their account.
// Without one (or if it has run out) the order is placed without an account, as before.
// One order can hold both brands (each line says its brand), collected from the one kitchen and paid in one go through
// Tommy Sugo's account. body.brand is the page it came from: "tommy", "merles", or "both" (the combined shop).
import { adminClient, BRANDS, getSecret } from "../_shared/yoco.ts";
import { OrderError, priceOrder, type RequestedLine } from "../_shared/order-pricing.ts";
import { accountOf, BRAND_NAMES, checkoutFetch, CORS, orderLink, reply, siteUrl } from "../_shared/orders.ts";
import { callerAddress, hashed, withinLimits } from "../_shared/rate-limit.ts";
import { closedMessage, shopClosedMessage } from "../_shared/store-hours.ts";

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/;
const YOCO_MIN_CENTS = 200; // Yoco doesn't accept less
// Orders started in LIMIT_MINUTES: by one address, for one email, and by everyone together. Far above what real
// customers do; a flood past them is refused before it reaches Yoco or the stock.
const LIMIT_MINUTES = 10;
const ORDER_LIMITS = { address: 8, email: 5, all: 60 };
const UNPAID_MINUTES = 30; // an unpaid order's stock is released after this (also in the expire-unpaid-orders job)
const clean = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);

function randomHex(bytes: number) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes))).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomCode() {
  // Rejects the few values that would make some codes more likely than others.
  const values = new Uint32Array(1);
  do crypto.getRandomValues(values); while (values[0] >= 4294960000);
  return String(values[0] % 10000).padStart(4, "0");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply({ ok: false, error: "Use POST." }, 405);

  const body = await req.json().catch(() => null);
  if (!body) return reply({ ok: false, error: "Something went wrong. Please try again." }, 400);
  const page = String(body.brand ?? "");
  if (!BRANDS.includes(page) && page !== "both") return reply({ ok: false, error: "Online ordering isn't available here yet." });
  const pageBrand = BRANDS.includes(page) ? page : undefined;
  const lineBrands = Array.isArray(body.lines) ? body.lines.map((l: { brand?: unknown }) => l?.brand ?? pageBrand) : [];
  if (lineBrands.some((b: unknown) => !BRANDS.includes(String(b)))) return reply({ ok: false, error: "Please refresh the page and add your items again." });
  const brands: string[] = [...new Set(lineBrands as string[])].sort();
  // A single-brand order is that brand's; one holding both is filed under the account they're paid through.
  const brand = brands.length === 1 ? brands[0] : accountOf(brands[0] ?? "tommy");

  const name = clean(body.name, 100);
  const email = clean(body.email, 200);
  const phone = clean(body.phone, 40);
  if (!name) return reply({ ok: false, error: "Add your name so we know whose order it is." });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply({ ok: false, error: "Add an email address so we can send your collection code." });

  const db = adminClient();
  const bearer = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const customerId = bearer.split(".").length === 3
    ? (await db.auth.getUser(bearer).catch(() => null))?.data?.user?.id ?? null
    : null;
  try {
    const key = await getSecret(db, accountOf(brand), "checkout_key");
    if (!key) return reply({ ok: false, error: "Online payments aren't switched on yet. Please order in person or call us." });

    // Each brand with something from its menu in the order has to be taking orders: within its opening hours and
    // switched on. Anything from the Shop needs the Shop's own switch on instead. The page hides the buttons when it
    // isn't, but a page left open can be out of date.
    const ordering = await db.rpc("ordering_status");
    if (ordering.error) throw new Error("Couldn't check the opening hours: " + ordering.error.message);
    const fromShop = (l: { kind?: unknown }) => l?.kind === "shop";
    const given: { kind?: unknown }[] = Array.isArray(body.lines) ? body.lines : [];
    const menuBrands = brands.filter((b) => given.some((l, i) => lineBrands[i] === b && !fromShop(l)));
    const closed = [closedMessage(ordering.data, menuBrands, BRAND_NAMES), given.some(fromShop) ? shopClosedMessage(ordering.data) : null]
      .filter(Boolean).join(" ");
    if (closed) return reply({ ok: false, closed: true, error: closed });

    // Release stock held by orders nobody paid for, so it counts as available for this one.
    const expired = await db.rpc("expire_unpaid_orders", { p_minutes: UNPAID_MINUTES });
    if (expired.error) console.error(JSON.stringify({ outcome: "couldn't expire unpaid orders", reason: expired.error.message }));

    const requested: RequestedLine[] = body.lines;
    if (!Array.isArray(requested)) throw new OrderError("Add something to your order first.");
    const ids = (kind: string) => [...new Set(requested.filter((l) => l?.kind === kind).map((l) => String(l.itemId)))];
    const uuid = /^[0-9a-f-]{36}$/i;
    if (requested.some((l) => !uuid.test(String(l?.itemId)))) throw new OrderError("Please refresh the page and add your items again.");
    const [menu, shop] = await Promise.all([
      db.from("menu_items").select("*").in("brand", brands).in("id", ids("menu")),
      db.from("shop_items").select("*").in("brand", brands).in("id", ids("shop")),
    ]);
    if (menu.error || shop.error) throw new Error("Couldn't read the menu.");
    const { lines, totalCents } = priceOrder(requested, menu.data, shop.data, pageBrand);
    if (totalCents < YOCO_MIN_CENTS) throw new OrderError(`Online orders need to be at least R${YOCO_MIN_CENTS / 100}.`);

    // Only an order that would otherwise go ahead counts towards the limits.
    const allowed = await withinLimits(db, "order", LIMIT_MINUTES, [
      { who: await hashed("address:" + callerAddress(req.headers)), max: ORDER_LIMITS.address },
      { who: await hashed("email:" + email), max: ORDER_LIMITS.email },
      { who: "all", max: ORDER_LIMITS.all },
    ]);
    if (!allowed) return reply({ ok: false, error: "We're getting a lot of orders right now. Please wait a few minutes and try again." });

    // A test setup can return to a local copy of the site, so checkout can be tried before it's published.
    const isTest = key.startsWith("sk_test");
    const base = isTest && LOCAL.test(String(body.returnBase)) ? body.returnBase : siteUrl(brands.length > 1 ? "both" : brand);
    const accessToken = randomHex(32);
    const { data: order, error } = await db.from("orders").insert({
      brand,
      brands,
      access_token: accessToken,
      collection_code: randomCode(),
      customer_name: name,
      customer_email: email,
      customer_phone: phone || null,
      collect_from: clean(body.collectFrom, 200) || null,
      total: totalCents / 100,
      customer_id: customerId,
      payment_provider: "yoco",
      payment_mode: isTest ? "test" : "live",
    }).select("id, number").single();
    if (error) throw new Error("Couldn't save your order.");
    const saved = await db.from("order_lines").insert(lines.map((l) => ({ ...l, order_id: order.id })));
    if (saved.error) {
      await db.from("orders").delete().eq("id", order.id);
      throw new Error("Couldn't save your order.");
    }

    // Before going to payment: take the counted shop items off the shelf, all or nothing. If someone else got there
    // first, the order is dropped and the customer is told what's left.
    const held = await db.rpc("reserve_order_stock", { p_order_id: order.id });
    if (held.error) {
      await db.from("orders").delete().eq("id", order.id);
      if (held.error.hint === "out_of_stock") throw new OrderError(held.error.message);
      throw new Error("Couldn't reserve stock: " + held.error.message);
    }

    try {
      const link = orderLink(accessToken, base);
      const checkout = await checkoutFetch(key, "/checkouts", {
        method: "POST",
        headers: { "Idempotency-Key": order.id },
        body: JSON.stringify({
          amount: totalCents,
          currency: "ZAR",
          successUrl: link,
          cancelUrl: `${link}&paid=cancelled`,
          failureUrl: `${link}&paid=failed`,
          externalId: order.id,
          metadata: { orderId: order.id, orderNumber: order.number },
          lineItems: lines.map((l) => ({
            displayName: l.name.slice(0, 200),
            quantity: l.qty,
            pricingDetails: { price: Math.round(l.unit_price * 100) },
          })),
        }),
      });
      await db.from("orders").update({
        checkout_id: checkout.id,
        checkout_url: checkout.redirectUrl,
        payment_mode: checkout.processingMode === "live" ? "live" : "test",
      }).eq("id", order.id);
      return reply({ ok: true, redirectUrl: checkout.redirectUrl });
    } catch (e) {
      await db.from("orders").update({ status: "cancelled", cancelled_at: new Date().toISOString(), cancel_reason: "unpaid" }).eq("id", order.id);
      await db.rpc("return_order_stock", { p_order_id: order.id });
      console.error(JSON.stringify({ order: order.id, reason: (e as Error).message }));
      return reply({ ok: false, error: "We couldn't start your payment. You haven't been charged. Please try again." });
    }
  } catch (e) {
    if (e instanceof OrderError) return reply({ ok: false, error: e.message });
    console.error(JSON.stringify({ reason: (e as Error).message }));
    return reply({ ok: false, error: "Something went wrong. You haven't been charged. Please try again." });
  }
});
