// Shared by the order functions: what happens once an order is paid, PayFast's settings and the Yoco Checkout API.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.95.0";
import { getApiKey, getSecret, yocoJson } from "./yoco.ts";
import type { PayfastMode } from "./payfast.ts";
import { pickupOf } from "./pickup.ts";

// Each brand's site, where its order links and Yoco Checkout return. Only deploy the order functions with these once
// the subdomains are live: until then, orders would link to addresses that don't open.
const SITE_URLS: Record<string, string> = {
  tommy: "https://tommy.mmmunch.com",
  merles: "https://merles.mmmunch.com",
};
export const siteUrl = (brand: string) => SITE_URLS[brand] ?? "https://www.mmmunch.com";

// Both brands take payments, receive the payment webhook and send order emails through Tommy Sugo's setup (Merle's
// sells through Tommy Sugo's Yoco and PayFast accounts). An order holding both brands is filed under that account's brand.
const PAYS_THROUGH: Record<string, string> = { tommy: "tommy", merles: "tommy" };
export const accountOf = (brand: string) => PAYS_THROUGH[brand] ?? "tommy";
export const brandsPaidThrough = (account: string) => Object.keys(PAYS_THROUGH).filter((b) => PAYS_THROUGH[b] === account);
export const CHECKOUT_API = "https://payments.yoco.com/api";

export const BRAND_NAMES: Record<string, string> = { tommy: "Tommy Sugo", merles: "Merle's" };
// "Tommy Sugo", or "Tommy Sugo & Merle's" for an order holding both.
// deno-lint-ignore no-explicit-any
export const shopName = (order: any) =>
  ((order.brands?.length ? order.brands : [order.brand]) as string[]).map((b) => BRAND_NAMES[b] ?? b).join(" & ");

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

export const reply = (body: object, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

export const orderLink = (token: string, base: string) => `${base}/order.html?t=${token}`;

export async function checkoutFetch(key: string, path: string, init: RequestInit = {}) {
  const res = await fetch(CHECKOUT_API + path, {
    ...init,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...init.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.warn(JSON.stringify({ checkout: path, status: res.status, reason: body.reason, message: body.message }));
    throw new Error(res.status === 401 || res.status === 403
      ? "Yoco didn't accept this Checkout key."
      : body.message ?? `Yoco Checkout returned an error (${res.status}).`);
  }
  return body;
}

// The PayFast details of an account (a brand in PAYS_THROUGH's values), or null when PayFast isn't set up there.
export async function getPayfast(db: SupabaseClient, account: string) {
  const { data, error } = await db.from("yoco_connections")
    .select("payfast_merchant_id, payfast_merchant_key, payfast_mode").eq("brand", account).maybeSingle();
  if (error) throw new Error("Couldn't read the PayFast details.");
  if (!data?.payfast_merchant_id) return null;
  return {
    merchantId: data.payfast_merchant_id as string,
    merchantKey: data.payfast_merchant_key as string,
    mode: data.payfast_mode as PayfastMode,
    passphrase: await getSecret(db, account, "payfast_passphrase"),
  };
}

export async function sendEmail(
  db: SupabaseClient,
  brand: string,
  message: { to: string; subject: string; html: string; text: string; reply_to?: string },
) {
  const key = await getSecret(db, brand, "email_key");
  const { data: connection } = await db.from("yoco_connections").select("email_from").eq("brand", brand).single();
  if (!key || !connection?.email_from) throw new Error("Order emails aren't set up in Settings yet.");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: connection.email_from, ...message }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    console.warn(JSON.stringify({ email: res.status, name: body.name, message: body.message }));
    throw new Error(body.message ?? `The email service returned an error (${res.status}).`);
  }
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const rand = (value: number | string) => "R" + Number(value).toFixed(2).replace(/\.00$/, "");

// deno-lint-ignore no-explicit-any
type Order = any;

async function linesOf(db: SupabaseClient, orderId: string) {
  const { data, error } = await db.from("order_lines").select("name, qty, unit_price").eq("order_id", orderId).order("position");
  if (error) throw new Error("Couldn't read the order's items.");
  return data as { name: string; qty: number; unit_price: number }[];
}

// Our own inbox (the Google Workspace account tommy@spontanik.co.za): new orders and the website's forms go here.
export const STAFF_INBOX = "tommy@mmmunch.com";

// Never throws: a failed email shouldn't lose a paid order. The Orders tab shows the problem and can send it again.
export async function sendOrderEmail(db: SupabaseClient, order: Order) {
  try {
    const shop = shopName(order);
    const link = orderLink(order.access_token, siteUrl(order.brand));
    const lines = await linesOf(db, order.id);
    const list = lines.map((l) => `${l.qty} × ${l.name} (${rand(l.qty * l.unit_price)})`);
    const pickup = pickupOf(order.collect_from);
    await sendEmail(db, accountOf(order.brand), {
      to: order.customer_email,
      subject: `${shop} order #${order.number}: your collection code is ${order.collection_code}`,
      text: [
        `Thanks ${order.customer_name}, we've got your order.`,
        "",
        `Your collection code: ${order.collection_code}`,
        "You'll need to give us this code when you collect your order.",
        "",
        `Collect from: ${pickup.place}`,
        ...(pickup.map ? [`Map: ${pickup.map}`] : []),
        "",
        `Follow your order: ${link}`,
        "",
        ...list,
        `Total paid: ${rand(order.total)}`,
      ].join("\n"),
      html: `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#000;max-width:520px">
<h1 style="font-size:24px;margin:0 0 16px">Thanks ${escapeHtml(order.customer_name)}, we've got your order.</h1>
<p style="margin:0 0 4px">Your collection code</p>
<p style="font-size:40px;font-weight:700;letter-spacing:8px;margin:0 0 4px">${order.collection_code}</p>
<p style="margin:0 0 24px">You'll need to give us this code when you collect your order.</p>
<p style="margin:0 0 4px">Collect from</p>
<p style="font-weight:700;margin:0 0 ${pickup.map ? "4px" : "24px"}">${escapeHtml(pickup.place)}</p>
${pickup.map ? `<p style="margin:0 0 24px"><a href="${pickup.map}" style="color:#000;font-weight:700">Open the pickup pin on the map</a></p>\n` : ""}<p style="margin:0 0 24px"><a href="${link}" style="display:inline-block;background:#000;color:#fff;padding:12px 20px;text-decoration:none;font-weight:700">Follow your order</a></p>
<ul style="padding-left:20px;margin:0 0 8px">${list.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>
<p style="font-weight:700;margin:0">Total paid: ${rand(order.total)}</p>
<p style="margin:24px 0 0;color:#555;font-size:14px">${escapeHtml(shop)} order #${order.number}</p>
</div>`,
    });
    await db.from("orders").update({ email_sent_at: new Date().toISOString(), email_error: null }).eq("id", order.id);
  } catch (e) {
    await db.from("orders").update({ email_error: (e as Error).message }).eq("id", order.id);
  }
}

// Records the sale in Yoco. Never throws, for the same reason as the email. The collection code is left out on purpose:
// it would let anyone at the till read it.
export async function recordInYoco(db: SupabaseClient, order: Order) {
  try {
    const { key } = await getApiKey(db, order.brand);
    if (!key) throw new Error("No Yoco API key is saved in Settings.");
    const { data: connection } = await db.from("yoco_connections").select("location_id").eq("brand", order.brand).single();
    const lines = await linesOf(db, order.id);
    const money = (rand: number | string) => ({ amount: Math.round(Number(rand) * 100), currency: "ZAR" });
    const created = await yocoJson(key, "/v1/orders/", {
      method: "POST",
      body: JSON.stringify({
        currency: "ZAR",
        channel: "website",
        external_id: order.id,
        name: `Online #${order.number} · ${order.customer_name}`,
        note: order.customer_phone ? `Phone: ${order.customer_phone}` : undefined,
        location_id: connection?.location_id ?? undefined,
        line_items: lines.map((l) => ({ name: l.name, quantity: String(l.qty), unit_price: money(l.unit_price) })),
        // A test payment took no money, so it isn't recorded as paid.
        payment: order.payment_mode === "live" ? { amount: money(order.total), method: "other", tender: "Website" } : undefined,
      }),
    });
    await db.from("orders").update({ yoco_order_id: created.id, yoco_order_error: null }).eq("id", order.id);
  } catch (e) {
    await db.from("orders").update({ yoco_order_error: (e as Error).message }).eq("id", order.id);
  }
}

// Tells us a website order has been paid. Leaves out the collection code on purpose: staff never see it, so collecting
// still needs the customer's own code. Replies go to the customer. Never throws: it's only a heads-up, and the kitchen
// screen and the admin's Orders tab have the order either way.
export async function sendNewOrderNotice(db: SupabaseClient, order: Order) {
  try {
    const shop = shopName(order);
    const lines = await linesOf(db, order.id);
    const list = lines.map((l) => `${l.qty} × ${l.name} (${rand(l.qty * l.unit_price)})`);
    const test = order.payment_mode === "test";
    const rows: [string, string][] = [
      ["Customer", order.customer_name],
      ["Email", order.customer_email],
      ...(order.customer_phone ? [["Cell", order.customer_phone] as [string, string]] : []),
      ...(order.collect_from ? [["Collect from", order.collect_from] as [string, string]] : []),
      ["Paid", `${rand(order.total)}${order.payment_provider ? ` by ${order.payment_provider === "payfast" ? "PayFast" : "Yoco"}` : ""}${test ? " (TEST payment, no money taken)" : ""}`],
    ];
    await sendEmail(db, accountOf(order.brand), {
      to: STAFF_INBOX,
      reply_to: order.customer_email,
      subject: `${test ? "[TEST] " : ""}New ${shop} order #${order.number}: ${order.customer_name}, ${rand(order.total)}`,
      text: [
        `New ${shop} order #${order.number}${test ? " (test payment)" : ""}`,
        "",
        ...rows.map(([k, v]) => `${k}: ${v}`),
        "",
        ...list,
        `Total: ${rand(order.total)}`,
        "",
        "It's on the kitchen screen and in the admin's Orders tab: https://admin.mmmunch.com/",
      ].join("\n"),
      html: `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#000;max-width:520px">
<h1 style="font-size:22px;margin:0 0 16px">${test ? '<span style="color:#b00">[TEST]</span> ' : ""}New ${escapeHtml(shop)} order #${order.number}</h1>
<table style="border-collapse:collapse;margin:0 0 16px">${rows.map(([k, v]) =>
        `<tr><td style="padding:2px 16px 2px 0;color:#555;vertical-align:top">${k}</td><td style="padding:2px 0">${escapeHtml(v)}</td></tr>`).join("")}</table>
<ul style="padding-left:20px;margin:0 0 8px">${list.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>
<p style="font-weight:700;margin:0 0 24px">Total: ${rand(order.total)}</p>
<p style="margin:0"><a href="https://admin.mmmunch.com/" style="display:inline-block;background:#000;color:#fff;padding:12px 20px;text-decoration:none;font-weight:700">Open the admin</a></p>
</div>`,
    });
  } catch (e) {
    console.warn(JSON.stringify({ order: order.id, outcome: "new-order email not sent", reason: (e as Error).message }));
  }
}

// Tells us money came in for an order that can't take it: staff had cancelled it, or it was already paid for. Nothing
// else notices this, so without the email the customer has paid and nobody knows. Never throws.
export async function sendRefundNotice(db: SupabaseClient, order: Order, payment: { id: string; amount: number }, why: string) {
  try {
    const paid = rand(payment.amount / 100);
    const rows: [string, string][] = [
      ["Order", `#${order.number} (${shopName(order)})`],
      ["Customer", order.customer_name],
      ["Email", order.customer_email],
      ...(order.customer_phone ? [["Cell", order.customer_phone] as [string, string]] : []),
      ["Paid", `${paid} by Yoco`],
      ["Yoco payment", payment.id],
      ["Why", why],
    ];
    await sendEmail(db, accountOf(order.brand), {
      to: STAFF_INBOX,
      reply_to: order.customer_email,
      subject: `Refund needed: ${paid} paid for order #${order.number}, ${order.customer_name}`,
      text: [
        `A payment of ${paid} came in for order #${order.number}, but the order wasn't confirmed.`,
        "",
        ...rows.map(([k, v]) => `${k}: ${v}`),
        "",
        "The customer has not been sent a collection code. Refund the payment in Yoco, or contact the customer.",
      ].join("\n"),
      html: `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#000;max-width:520px">
<h1 style="font-size:22px;margin:0 0 16px">Refund needed: order #${order.number}</h1>
<p style="margin:0 0 16px">A payment of ${paid} came in, but the order wasn't confirmed.</p>
<table style="border-collapse:collapse;margin:0 0 16px">${rows.map(([k, v]) =>
        `<tr><td style="padding:2px 16px 2px 0;color:#555;vertical-align:top">${k}</td><td style="padding:2px 0">${escapeHtml(v)}</td></tr>`).join("")}</table>
<p style="margin:0">The customer has not been sent a collection code. Refund the payment in Yoco, or contact the customer.</p>
</div>`,
    });
  } catch (e) {
    console.error(JSON.stringify({ order: order.id, outcome: "refund email not sent", reason: (e as Error).message }));
  }
}
