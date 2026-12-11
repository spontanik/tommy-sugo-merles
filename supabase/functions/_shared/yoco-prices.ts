// Pure logic for sending the product list's till prices to Yoco: what would change, the item to send back, and
// checking what Yoco kept. No Deno or network dependencies so it can be tested on its own.
//
// Yoco has no way to change just a price: an item is replaced whole (PUT /v1/items/{id}), and a size left out of it
// is deleted. So the item is read first, sent back with only the prices changed, and read again to check nothing else
// moved. Anything this can't send back exactly as it was (location prices, more than one photo, stock counting, choices
// on a single size) is left for Yoco's own screens, and the preview says why.

// deno-lint-ignore no-explicit-any
type Json = any;

export type Product = { sku: string; name: string; kind: string; price: number | null; till_price: number | null; is_active: boolean };
export type Variant = { yoco_id: string; item_id: string | null; name: string; option_label: string | null; sku: string | null; price: number | null; is_deleted: boolean };
export type Change = { sku: string; name: string; itemId: string; variantId: string; from: number | null; to: number };
export type Problem = { sku: string; name: string; text: string };

const cents = (rand: number | string) => Math.round(Number(rand) * 100);

// What the till should charge for each product, and where Yoco differs.
export function planPrices(products: Product[], variants: Variant[]): { changes: Change[]; problems: Problem[] } {
  // Each brand keeps its own copy of the shared Yoco account's items: one row per Yoco variant is enough, the first
  // given (the caller puts the latest first).
  const live = new Map<string, Variant>();
  const seen = new Set<string>();
  for (const v of variants) {
    // Only the first copy of each counts: a size deleted in Yoco may still look live in an older copy.
    if (seen.has(v.yoco_id)) continue;
    seen.add(v.yoco_id);
    if (!v.is_deleted && v.sku && v.item_id) live.set(v.yoco_id, v);
  }
  const bySku = new Map<string, Variant[]>();
  for (const v of live.values()) bySku.set(v.sku!, [...(bySku.get(v.sku!) ?? []), v]);

  const changes: Change[] = [], problems: Problem[] = [];
  for (const p of products) {
    if (!p.is_active || p.kind === "part") continue;
    const want = p.till_price ?? p.price;
    const vs = bySku.get(p.sku) ?? [];
    if (want === null || want === undefined || !vs.length) continue;
    if (vs.length > 1) {
      problems.push({ sku: p.sku, name: p.name, text: `${vs.length} Yoco items or sizes share this SKU. Give each its own in Yoco first.` });
      continue;
    }
    const v = vs[0];
    if (v.price === null || cents(v.price) !== cents(want)) {
      changes.push({ sku: p.sku, name: v.option_label ? `${v.name} · ${v.option_label}` : v.name, itemId: v.item_id!, variantId: v.yoco_id,
        from: v.price === null ? null : Number(v.price), to: Number(want) });
    }
  }
  changes.sort((a, b) => a.name.localeCompare(b.name));
  return { changes, problems };
}

export class CantSend extends Error {}

const money = (amount: number, currency: string) => ({ amount, currency });
const list = (v: unknown): Json[] => (Array.isArray(v) ? v : []);

// The item as Yoco's update wants it, from the item as Yoco sent it, with new prices (cents) for some of its sizes.
export function itemUpdate(item: Json, prices: Map<string, number>): Json {
  const variants = list(item?.variants);
  if (!variants.length) throw new CantSend("Yoco sent the item without its sizes.");
  for (const id of prices.keys()) if (!variants.some((v) => v.id === id)) throw new CantSend("The size isn't on the item in Yoco any more.");
  if (list(item.price_overrides).length || variants.some((v) => list(v.price_overrides).length)) {
    throw new CantSend("It has a different price at some locations in Yoco. Change it in Yoco.");
  }
  if (variants.some((v) => list(v.modifier_groups).length)) throw new CantSend("One of its sizes has its own choices in Yoco. Change it in Yoco.");
  if (list(item.images).length > 1) throw new CantSend("It has more than one photo in Yoco. Change it in Yoco.");
  if ((item.stock_tracking ?? "none") !== "none") throw new CantSend("Yoco counts its stock. Change it in Yoco for now.");
  const currency = item.default_price?.currency ?? "ZAR";

  const body = {
    name: item.name,
    type: item.type ?? "product",
    brand_id: item.brand_id ?? null,
    description: item.description ?? null,
    category_id: item.category_id ?? null,
    image_id: list(item.images)[0]?.id ?? null,
    default_barcode: item.default_barcode ?? null,
    default_cost_price: item.default_cost_price ?? null,
    default_duration: item.default_duration ?? null,
    default_price: item.default_price,
    tax_ids: list(item.taxes).map((t) => t.id),
    location_availability: item.location_availability ?? null,
    modifier_groups: list(item.modifier_groups).map((g) => ({ id: g.id, ordinal: g.ordinal })),
    options: list(item.options).map((o) => ({ id: o.id, name: o.name, values: list(o.values).map((x) => ({ name: x.name })) })),
    price_overrides: [],
    stock_tracking: item.stock_tracking ?? "none",
    variants: variants.map((v) => ({
      id: v.id,
      sku: v.sku ?? null,
      barcode: v.barcode ?? null,
      cost_price: v.cost_price ?? null,
      duration: v.duration ?? null,
      is_enabled: v.is_enabled !== false,
      location_availability: v.location_availability ?? null,
      selected_options: list(v.selected_options).map((s) => ({ name: s.name, value: s.value })),
      modifier_groups: [],
      price: prices.has(v.id) ? money(prices.get(v.id)!, currency) : v.price ?? null,
    })),
  };
  // With one size, the item's own price is that size's price.
  if (variants.length === 1 && prices.has(variants[0].id)) body.default_price = money(prices.get(variants[0].id)!, currency);
  return body;
}

// What should be the same before and after: everything this doesn't mean to change.
function shape(item: Json, withGroups = true) {
  return JSON.stringify({
    name: item?.name, brand: item?.brand_id ?? null, category: item?.category_id, type: item?.type, stock: item?.stock_tracking ?? "none",
    taxes: list(item?.taxes).map((t) => t.id).sort(),
    groups: withGroups ? list(item?.modifier_groups).map((g) => g.id + ":" + g.ordinal).sort() : null,
    options: list(item?.options).map((o) => o.name + "=" + list(o.values).map((x) => x.name).join("|")),
    images: list(item?.images).map((i) => i.id),
    variants: list(item?.variants).map((v) => [v.id, v.sku, v.is_enabled, list(v.selected_options).map((s) => s.name + "=" + s.value).join(",")]),
  });
}

// Checks Yoco kept the item as it was, with the new prices. Returns what's wrong, or null.
export function checkUpdate(before: Json, after: Json, prices: Map<string, number>): string | null {
  if (shape(before) !== shape(after)) return "Yoco changed more than the price. Check the item in Yoco.";
  for (const v of list(after?.variants)) {
    const want = prices.has(v.id) ? prices.get(v.id)! : list(before.variants).find((b) => b.id === v.id)?.price?.amount;
    if ((v.price?.amount ?? after.default_price?.amount) !== want) return "Yoco didn't keep the new price. Check the item in Yoco.";
  }
  return null;
}

// ---------- Making one size its own item ----------
// Yoco gives every size of an item that doesn't count stock the item's SKU, so two sizes can't have products of their
// own. This makes a size into an item of its own, named for it ("Double Schnitz Roll"), with the item's brand,
// category, taxes, choices and photo and the size's price. Yoco picks the new item's SKU. Yoco's API won't take a size
// off an item, so that's done in Yoco afterwards.
export function itemFromSize(item: Json, variantId: string) {
  const from = itemUpdate(item, new Map());
  const size = list(item.variants).find((v) => v.id === variantId);
  if (!size) throw new CantSend("The size isn't on the item in Yoco any more.");
  if (list(item.variants).length < 2) throw new CantSend("The item has only one size.");
  const value = list(size.selected_options).map((s) => s.value).filter(Boolean).join(" ");
  if (!value) throw new CantSend("Yoco sent the size without its name.");
  const price = size.price ?? item.default_price;
  return {
    name: `${value} ${item.name}`.slice(0, 255),
    type: "product",
    brand_id: from.brand_id,
    description: from.description,
    category_id: from.category_id,
    image_id: from.image_id,
    default_barcode: null,
    default_cost_price: size.cost_price ?? item.default_cost_price ?? null,
    default_duration: null,
    default_price: price,
    tax_ids: from.tax_ids,
    location_availability: from.location_availability,
    modifier_groups: from.modifier_groups,
    options: [],
    price_overrides: [],
    stock_tracking: "none",
    variants: [],
  } as Json;
}

// A new item like an existing one (brand, category, taxes, choices, photo), with its own name and price (cents), no
// sizes and no stock count. Yoco picks its SKU.
export function itemLike(item: Json, name: string, cents: number): Json {
  const from = itemUpdate(item, new Map());
  if (!name.trim()) throw new CantSend("Give the new item a name.");
  if (!Number.isInteger(cents) || cents <= 0) throw new CantSend("Give the new item a price.");
  return {
    name: name.trim().slice(0, 255), type: "product", brand_id: from.brand_id, description: from.description,
    category_id: from.category_id, image_id: from.image_id, default_barcode: null, default_cost_price: null,
    default_duration: null, default_price: money(cents, item.default_price?.currency ?? "ZAR"), tax_ids: from.tax_ids,
    location_availability: from.location_availability, modifier_groups: from.modifier_groups, options: [],
    price_overrides: [], stock_tracking: "none", variants: [],
  };
}

// ---------- An item's choices ----------
// Which of the account's choice groups ("Choose your sauce") an item offers. Like a price, Yoco only takes this as the
// whole item sent back, so the same limits apply. Groups the item already has keep their order, and new ones go last.
export type ChoiceGroup = { id: string; name: string; min: number; max: number | null; options: string[]; on: boolean };

const byOrdinal = (a: Json, b: Json) => (a.ordinal ?? 0) - (b.ordinal ?? 0);

// Every group in the account, as the picker shows it, with the item's own ticked and first.
export function choiceGroups(item: Json, groups: Json[]): ChoiceGroup[] {
  const has = [...list(item?.modifier_groups)].sort(byOrdinal).map((g) => String(g.id));
  const place = (id: string) => (has.indexOf(id) < 0 ? has.length : has.indexOf(id));
  return list(groups)
    .map((g) => ({
      id: String(g.id), name: String(g.name ?? ""), min: Number(g.min_selections ?? 0), max: g.max_selections ?? null,
      options: [...list(g.modifiers)].sort(byOrdinal).map((m) => String(m.name ?? "")), on: has.includes(String(g.id)),
    }))
    .sort((a, b) => place(a.id) - place(b.id) || a.name.localeCompare(b.name));
}

// Why the item's choices can't be changed from here, or null.
export function choicesBlocked(item: Json): string | null {
  try {
    itemUpdate(item, new Map());
    return null;
  } catch (e) {
    if (e instanceof CantSend) return e.message;
    throw e;
  }
}

export function itemWithGroups(item: Json, groupIds: string[]): Json {
  const body = itemUpdate(item, new Map());
  const want = [...new Set(groupIds.map(String))];
  const kept = [...list(item.modifier_groups)].sort(byOrdinal).map((g) => String(g.id)).filter((id) => want.includes(id));
  body.modifier_groups = [...kept, ...want.filter((id) => !kept.includes(id))].map((id, ordinal) => ({ id, ordinal }));
  return body;
}

// Checks Yoco kept the item as it was, with exactly these groups. Returns what's wrong, or null.
export function checkGroups(before: Json, after: Json, groupIds: string[]): string | null {
  if (shape(before, false) !== shape(after, false)) return "Yoco changed more than the choices. Check the item in Yoco.";
  for (const v of list(after?.variants)) {
    const was = list(before?.variants).find((b) => b.id === v.id)?.price?.amount;
    if (v.price?.amount !== was) return "Yoco changed a price. Check the item in Yoco.";
  }
  const got = list(after?.modifier_groups).map((g) => String(g.id)).sort().join(",");
  if (got !== [...new Set(groupIds.map(String))].sort().join(",")) return "Yoco didn't keep the choices. Check the item in Yoco.";
  return null;
}
