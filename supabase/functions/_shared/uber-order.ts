// Pure logic for Uber Eats orders: checking a notification is Uber's, and turning Uber's order into ours. No Deno or
// network dependencies so it can be tested on its own.
// Uber's shapes: developer.uber.com/docs/eats/references/api/order_suite (version 1.0.0).

// Uber cancels an order nobody has accepted after this long.
export const ACCEPT_MS = 11.5 * 60 * 1000;

// Why the kitchen can't make an order, in Uber's terms. The first part is what the kitchen screen sends.
export const DECLINE_REASONS: Record<string, { type: string; info: string }> = {
  item: { type: "ITEM_ISSUE", info: "An item is not available" },
  busy: { type: "RESTAURANT_TOO_BUSY", info: "The kitchen is too busy" },
  closed: { type: "KITCHEN_CLOSED", info: "The kitchen is closed" },
  customer: { type: "CUSTOMER_CALLED_TO_CANCEL", info: "The customer asked to cancel" },
};

// deno-lint-ignore no-explicit-any
type Json = any;

// Uber signs the exact bytes it sent with the app's client secret (HMAC-SHA256, lowercase hex).
export async function signatureMatches(secret: string, raw: string, given: string | null): Promise<boolean> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(raw)));
  const expected = Array.from(mac).map((b) => b.toString(16).padStart(2, "0")).join("");
  const got = String(given ?? "").trim().toLowerCase();
  if (got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

const ID = /^[A-Za-z0-9-]{8,64}$/;

export type UberEvent = { id: string; type: string; storeId: string | null; orderIds: string[] };

// The order's id is meta.resource_id. Uber's own example has a different id at the end of resource_href, so that one is
// kept as a second try. The address itself is never used: our token only goes to Uber's addresses we know.
// A request to send the menu again is shaped differently: its id is webhook_meta.webhook_msg_uuid and its store is store_id.
export function readEvent(body: Json): UberEvent | null {
  const id = String(body?.event_id ?? body?.webhook_meta?.webhook_msg_uuid ?? ""), type = String(body?.event_type ?? "");
  if (!ID.test(id) || !type) return null;
  const inHref = String(body?.resource_href ?? "").split(/[?#]/)[0].split("/").pop() ?? "";
  const orderIds = [...new Set([String(body?.meta?.resource_id ?? ""), inHref])].filter((v) => ID.test(v));
  const storeId = String(body?.meta?.user_id ?? body?.meta?.store_id ?? body?.store_id ?? "");
  return { id, type: type.slice(0, 80), storeId: ID.test(storeId) ? storeId : null, orderIds };
}

// Where Uber says the order is. over: delivered or handed to the courier. failed: cancelled, declined or timed out.
export function stateOf(order: Json): "offered" | "accepted" | "over" | "failed" {
  switch (String(order?.state ?? "").toUpperCase()) {
    case "ACCEPTED": return "accepted";
    case "HANDED_OFF": case "SUCCEEDED": return "over";
    case "FAILED": return "failed";
    default: return "offered";
  }
}

// Uber writes time zones as -0500, which not every date parser takes.
function time(value: unknown): number | null {
  const t = Date.parse(String(value ?? "").replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
  return Number.isFinite(t) ? t : null;
}

const text = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ");
// Uber's money is in hundred-thousandths. Null when it isn't there.
const cents = (money: Json): number | null => {
  const e5 = Number(money?.gross?.amount_e5 ?? NaN);
  return Number.isFinite(e5) ? Math.round(e5 / 1000) : null;
};

export type CatalogueMatch = { yoco_id: string; sku: string | null };

export type PlatformLine = {
  position: number;
  brand: string;
  kind: "platform";
  item_id: null;
  sku: string | null;
  name: string;
  qty: number;
  unit_price: number;
  variant_id: string | null;
  modifier_ids: string[];
  note: string | null;
};

export type ReadOrder = {
  id: string;
  ref: string;
  storeId: string | null;
  customerName: string;
  note: string | null;
  createdAt: string;
  acceptBy: string;
  dueAt: string | null;
  total: number;
  lines: PlatformLine[];
};


const codesOf = (item: Json) => [item?.external_data, item?.id].map((v) => text(v).toUpperCase()).filter(Boolean);

// The codes to look up in the Yoco catalogue. Each Uber item should carry its Xero item code as external data.
export function itemCodes(order: Json): string[] {
  return [...new Set<string>(itemsOf(order).flatMap(codesOf))];
}

function itemsOf(order: Json): Json[] {
  return (Array.isArray(order?.carts) ? order.carts : []).flatMap((c: Json) => Array.isArray(c?.items) ? c.items : []);
}

// An item's options, however deep they go, in the order Uber lists them.
function options(item: Json): { names: string[]; cartIds: string[]; notes: string[] } {
  const out = { names: [] as string[], cartIds: [] as string[], notes: [] as string[] };
  for (const group of Array.isArray(item?.selected_modifier_groups) ? item.selected_modifier_groups : []) {
    for (const m of Array.isArray(group?.selected_items) ? group.selected_items : []) {
      const n = Number(m?.quantity?.amount ?? 1);
      out.names.push((n > 1 ? n + "× " : "") + (text(m?.title) || text(m?.external_data) || "Option"));
      if (m?.cart_item_id) out.cartIds.push(String(m.cart_item_id));
      const ask = request(m);
      if (ask) out.notes.push(`${text(m?.title)}: ${ask}`);
      const deeper = options(m);
      out.names.push(...deeper.names);
      out.cartIds.push(...deeper.cartIds);
      out.notes.push(...deeper.notes);
    }
    for (const m of Array.isArray(group?.removed_items) ? group.removed_items : []) {
      if (text(m?.title)) out.names.push("NO " + text(m.title));
    }
  }
  return out;
}

// What the customer asked for on an item, allergies first. Never shortened.
function request(item: Json): string {
  const r = item?.customer_request;
  const allergens = (Array.isArray(r?.allergy?.allergens) ? r.allergy.allergens : []).map((a: unknown) => text(a).replace(/_/g, " ").toLowerCase()).filter(Boolean);
  const said = text(r?.allergy?.instructions);
  const allergy = allergens.length || said ? "ALLERGY: " + [allergens.join(", "), said].filter(Boolean).join(". ") : "";
  return [allergy, text(r?.special_instructions)].filter(Boolean).join(" · ");
}

// Turns Uber's order (fetched with expand=carts,payment) into ours. brand is the one whose store it is.
// Throws when there's nothing to cook, so an empty order never looks like a real one.
export function readOrder(order: Json, brand: string, rows: CatalogueMatch[], now = Date.now()): ReadOrder {
  const id = String(order?.id ?? "");
  if (!ID.test(id)) throw new Error("Uber's order has no id.");
  const items = itemsOf(order);
  if (!items.length) throw new Error("Uber's order has no items in it.");
  const bySku = new Map(rows.filter((r) => r.sku).map((r) => [String(r.sku).toUpperCase(), r]));

  // Each item and option has its own price, matched by cart_item_id. Uber's reference doesn't say whether an item's
  // price already includes its options, so the food total decides.
  const charges = order?.payment?.payment_detail?.item_charges;
  const priced = new Map<string, number>();
  let all = 0;
  for (const p of Array.isArray(charges?.price_breakdown) ? charges.price_breakdown : []) {
    const c = cents(p?.total);
    if (c === null) continue;
    const key = String(p?.cart_item_id ?? "");
    priced.set(key, (priced.get(key) ?? 0) + c);
    all += c;
  }
  const foodTotal = cents(charges?.total);
  const roots = items.reduce((sum: number, i: Json) => sum + (priced.get(String(i?.cart_item_id ?? "")) ?? 0), 0);
  const optionsIncluded = foodTotal !== null && all !== foodTotal && roots === foodTotal;

  const lines = items.map((item: Json, position: number): PlatformLine => {
    const match = codesOf(item).map((c) => bySku.get(c)).find(Boolean) ?? null;
    const opts = options(item);
    const qty = Math.max(1, Math.round(Number(item?.quantity?.amount ?? 1)) || 1);
    const total = [String(item?.cart_item_id ?? ""), ...(optionsIncluded ? [] : opts.cartIds)].reduce((sum, k) => sum + (priced.get(k) ?? 0), 0);
    return {
      position,
      brand,
      kind: "platform",
      item_id: null,
      sku: match?.sku ?? (text(item?.external_data) || null),
      name: (text(item?.title) || "Unnamed item") + (opts.names.length ? " · " + opts.names.join(", ") : ""),
      qty,
      unit_price: Math.max(0, Math.round(total / qty)) / 100,
      variant_id: match?.yoco_id ?? null,
      modifier_ids: [],
      note: [request(item), ...opts.notes].filter(Boolean).join(" · ") || null,
    };
  });

  const created = time(order?.created_time) ?? now;
  const due = time(order?.scheduled_order_target_delivery_time_range?.start_time);
  const primary = (order?.customers ?? []).find((c: Json) => c?.is_primary_customer) ?? order?.customers?.[0];
  const carts = Array.isArray(order?.carts) ? order.carts : [];
  const notes = [...new Set([order?.store_instructions, ...carts.map((c: Json) => c?.special_instructions)].map(text).filter(Boolean))];
  const cutlery = carts.some((c: Json) => c?.include_single_use_items === true) ? ["Include cutlery"] : [];
  const ref = text(order?.display_id).replace(/^#/, "").toUpperCase();
  return {
    id,
    ref: /^[A-Z0-9][A-Z0-9 #-]{0,30}$/.test(ref) ? ref : id.slice(-5).toUpperCase(),
    storeId: ID.test(String(order?.store?.id ?? "")) ? String(order.store.id) : null,
    customerName: (text(primary?.name?.display_name) || text(primary?.name?.first_name)).slice(0, 80),
    note: [...notes, ...cutlery].join(" · ").slice(0, 2000) || null,
    createdAt: new Date(created).toISOString(),
    acceptBy: new Date(created + ACCEPT_MS).toISOString(),
    dueAt: due !== null && due > created ? new Date(due).toISOString() : null,
    total: (foodTotal ?? lines.reduce((sum: number, l: PlatformLine) => sum + Math.round(l.unit_price * 100) * l.qty, 0)) / 100,
    lines,
  };
}
