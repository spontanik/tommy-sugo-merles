// Pure logic for publishing our menu to an Uber Eats store: what goes on it, Uber's version of it, and what would change.
// No Deno or network dependencies so it can be tested on its own.
// Uber's shapes: developer.uber.com/docs/eats/references/api/v2/put-eats-stores-storeid-menu
//
// An upload replaces the store's whole menu, and the menu's hours are the store's opening hours. So whatever we don't
// keep ourselves is carried over from the menu on Uber: the hours, photos, VAT, and what's been marked sold out there.

// deno-lint-ignore no-explicit-any
type Json = any;

export type OurOption = { id: string; name: string; cents: number; selected: boolean };
export type OurGroup = { id: string; name: string; min: number; max: number; options: OurOption[] };
export type OurItem = { id: string; sku: string | null; name: string; description: string; cents: number; photo: string | null; groups: OurGroup[] };
export type OurCategory = { id: string; title: string; items: OurItem[] };
export type Skipped = { name: string; why: string };
export type Period = { start_time: string; end_time: string };
export type Hours = { day_of_week: string; time_periods: Period[] }[];

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const LOCALE = "en_za";

const list = (value: unknown): Json[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ");
const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

// A markup is a percentage on top of our own price, rounded to a whole rand. Without one the price is ours to the cent.
export function uberCents(rand: number | string, markup: number): number {
  const cents = Math.round(Number(rand) * 100);
  return markup > 0 ? Math.round(cents * (1 + markup / 100) / 100) * 100 : cents;
}

// ---------- Our menu ----------
// The same items customers can order on the website. rows are menu_items, sections the menu sections, skus each Yoco
// variant's code. A Yoco item sold in more than one kind (pita, bowl) is one Uber item per kind, so each has its own code.
// An item with its own Uber price goes out at exactly that, every kind of it, whatever the markup. Its choices don't.
// A product with its own Uber price (uberBySku, from the product list) sets that one kind's price, and wins over the item's.
export function ourMenu(rows: Json[], sections: Json[], skus: Map<string, string | null>, markup: number, uberBySku = new Map<string, number>()) {
  const categories: OurCategory[] = [];
  const skipped: Skipped[] = [];
  const ownPrice: { name: string; cents: number; from: "product" | "item" }[] = [];
  const order = (a: Json, b: Json) => a.sort_order - b.sort_order;
  for (const s of [...sections].sort((a, b) => String(b.brand).localeCompare(String(a.brand)) || order(a, b))) {
    const items: OurItem[] = [];
    for (const row of rows.filter((r) => r.brand === s.brand && r.section === s.key).sort(order)) {
      const why = s.is_hidden ? "Its section is hidden"
        : row.is_hidden ? "Hidden on the menu"
        : row.yoco_listed === false ? "Not linked to Yoco"
        : !row.is_orderable ? "Can't be ordered online"
        : row.price === null ? "Unavailable in Yoco, or has no price"
        : null;
      if (why) { skipped.push({ name: row.name, why }); continue; }
      const photo = /^https:\/\//.test(String(row.image_url ?? "")) ? String(row.image_url) : null;
      const base = { description: text(row.description), photo };
      const own = Number(row.uber_price) > 0 ? uberCents(row.uber_price, 0) : null;
      const variants = list(row.yoco_options);
      if (!variants.length) {
        if (own !== null) ownPrice.push({ name: text(row.name), cents: own, from: "item" });
        items.push({ ...base, id: String(row.id), sku: null, name: text(row.name), cents: own ?? uberCents(row.price, markup), groups: [] });
        continue;
      }
      const several = variants.length > 1;
      const codes = variants.map((v) => skus.get(String(v.id)) ?? null);
      variants.forEach((v, n) => {
        const sku = codes[n];
        const product = sku && uberBySku.get(sku) ? uberCents(uberBySku.get(sku)!, 0) : null;
        const name = text(row.name) + (several && v.label ? ` (${text(v.label)})` : "");
        if (product !== null) ownPrice.push({ name, cents: product, from: "product" });
        else if (own !== null) ownPrice.push({ name, cents: own, from: "item" });
        items.push({
          ...base,
          id: several ? `${row.id}-${sku && codes.indexOf(sku) === n ? sku : n + 1}` : String(row.id),
          sku,
          name,
          cents: product ?? own ?? uberCents(v.price, markup),
          groups: list(v.groups).filter((g) => list(g.modifiers).length).map((g) => ({
            id: String(g.id),
            name: text(g.name),
            min: Math.max(0, Number(g.min) || 0),
            max: Math.min(list(g.modifiers).length, g.max === null || g.max === undefined ? Infinity : Number(g.max)),
            options: list(g.modifiers).map((m) => ({ id: String(m.id), name: text(m.name), cents: uberCents(m.price, markup), selected: !!m.selected })),
          })),
        });
      });
    }
    if (items.length) categories.push({ id: `${s.brand}-${s.key}`, title: text(s.title), items });
  }
  return { categories, skipped, ownPrice };
}

export const itemsIn = (categories: OurCategory[]) => categories.flatMap((c) => c.items);

// ---------- The menu on Uber ----------
export type TheirItem = { raw: Json; id: string; sku: string; name: string; description: string; cents: number; photo: string | null; choices: string };

const words = (value: Json) => text(Object.values(value?.translations ?? {})[0]);
const optionCents = (raw: Json, groupId: string) =>
  Number(list(raw?.price_info?.overrides).find((o) => o?.context_type === "MODIFIER_GROUP" && o?.context_value === groupId)?.price ?? raw?.price_info?.price ?? 0);

// One line that says everything about an item's choices, so two menus can be compared.
const choicesLine = (groups: { name: string; min: number; max: number | null; options: { name: string; cents: number }[] }[]) =>
  groups.map((g) => `${g.name} ${g.min}-${g.max ?? g.options.length}: ${g.options.map((o) => `${o.name} ${o.cents}`).join(", ")}`).join(" | ");

// The items sold on their own, in menu order. The rest of Uber's items are choices inside them.
export function theirItems(menu: Json): TheirItem[] {
  const items = new Map<string, Json>(list(menu?.items).map((i) => [String(i?.id), i]));
  const groups = new Map<string, Json>(list(menu?.modifier_groups).map((g) => [String(g?.id), g]));
  const shown = new Set(list(menu?.menus).flatMap((m) => list(m?.category_ids).map(String)));
  const ids = list(menu?.categories).filter((c) => shown.has(String(c?.id))).flatMap((c) => list(c?.entities).map((e) => String(e?.id)));
  return [...new Set(ids)].filter((id) => items.has(id)).map((id) => {
    const raw = items.get(id);
    return {
      raw,
      id,
      sku: text(raw.external_data).toUpperCase(),
      name: words(raw.title),
      description: words(raw.description),
      cents: Number(raw.price_info?.price ?? 0),
      photo: raw.image_url ? String(raw.image_url) : null,
      choices: choicesLine(list(raw.modifier_group_ids?.ids).map((g) => groups.get(String(g))).filter(Boolean).map((g) => ({
        name: words(g.title),
        min: Number(g.quantity_info?.quantity?.min_permitted ?? 0),
        max: g.quantity_info?.quantity?.max_permitted ?? null,
        options: list(g.modifier_options).map((o) => items.get(String(o?.id))).filter(Boolean).map((o) => ({ name: words(o.title), cents: optionCents(o, String(g.id)) })),
      }))),
    };
  })
    // Uber lists the same menu in a different order from one call to the next.
    .sort((a, b) => a.name.localeCompare(b.name) || a.cents - b.cents || (a.id < b.id ? -1 : 1));
}

// Which item on Uber is ours: one we published before, or else the one with the same code, or the same name.
function pairUp(categories: OurCategory[], theirs: TheirItem[]) {
  const pairs = new Map<string, TheirItem>();
  const free = new Set(theirs);
  const tests: ((o: OurItem, t: TheirItem) => boolean)[] = [
    (o, t) => o.id === t.id,
    (o, t) => !!o.sku && o.sku.toUpperCase() === t.sku,
    (o, t) => !!plain(t.name) && plain(o.name) === plain(t.name),
  ];
  for (const test of tests) {
    for (const o of itemsIn(categories)) {
      if (pairs.has(o.id)) continue;
      const t = [...free].find((x) => test(o, x));
      if (t) { pairs.set(o.id, t); free.delete(t); }
    }
  }
  return { pairs, left: [...free] };
}

// ---------- Opening hours ----------
// All the store's menus together, since that's when Uber has it open. Null when Uber has no hours for it.
export function hoursOf(menu: Json): Hours | null {
  const hours = DAYS.map((day) => {
    const periods = list(menu?.menus)
      // Uber's reference for reading a menu spells it without the second i.
      .flatMap((m) => list(m?.service_availability ?? m?.service_availablity))
      .filter((a) => String(a?.day_of_week).toLowerCase() === day)
      .flatMap((a) => list(a?.time_periods))
      .map((p) => ({ start_time: String(p?.start_time), end_time: String(p?.end_time) }))
      .sort((a, b) => a.start_time.localeCompare(b.start_time));
    const merged: Period[] = [];
    for (const p of periods) {
      const last = merged[merged.length - 1];
      if (last && p.start_time <= last.end_time) { if (p.end_time > last.end_time) last.end_time = p.end_time; }
      else merged.push({ ...p });
    }
    return { day_of_week: day, time_periods: merged };
  }).filter((d) => d.time_periods.length);
  return hours.length ? hours : null;
}

// For a store Uber has no hours for yet: the same hours every day. Uber refuses less than an hour.
export function everyDay(open: string, close: string): Hours {
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  if (!time.test(open) || !time.test(close)) throw new Error("Add the store's opening and closing times.");
  if (minutes(close) - minutes(open) < 60) throw new Error("The store has to close at least an hour after it opens, on the same day.");
  return DAYS.map((day_of_week) => ({ day_of_week, time_periods: [{ start_time: open, end_time: close }] }));
}

// ---------- What gets uploaded ----------
// VAT: the item's own on Uber, or the rate most of the menu there uses.
function usualTax(theirs: TheirItem[]): Json {
  const seen = new Map<string, number>();
  for (const t of theirs) {
    const tax = cleanTax(t.raw.tax_info);
    if (tax) seen.set(JSON.stringify(tax), (seen.get(JSON.stringify(tax)) ?? 0) + 1);
  }
  const top = [...seen.entries()].sort((a, b) => b[1] - a[1])[0];
  return top ? JSON.parse(top[0]) : {};
}
function cleanTax(tax: Json): Json | null {
  const kept = Object.fromEntries(["tax_rate", "vat_rate_percentage"].filter((k) => typeof tax?.[k] === "number").map((k) => [k, tax[k]]));
  return Object.keys(kept).length ? kept : null;
}

const soldOut = (raw: Json, now: number) => Number(raw?.suspension_info?.suspension?.suspend_until ?? 0) * 1000 > now;

export function uberMenu(categories: OurCategory[], current: Json, hours: Hours, title: string, now = Date.now()): Json {
  const theirs = theirItems(current);
  const { pairs } = pairUp(categories, theirs);
  const theirRaw = new Map<string, Json>(list(current?.items).map((i) => [String(i?.id), i]));
  const locale = Object.keys(list(current?.menus)[0]?.title?.translations ?? {})[0] ?? LOCALE;
  const say = (value: string) => ({ translations: { [locale]: value } });
  const tax = usualTax(theirs);

  const items: Json[] = [], groups: Json[] = [];
  // Yoco shares a group between items, but an item can switch some of its choices off. The same group with different
  // choices is a second group on Uber.
  const made = new Map<string, string>();
  const versions = new Map<string, number>();
  const used = new Set<string>();
  const groupId = (g: OurGroup) => {
    const key = JSON.stringify(g);
    const known = made.get(key);
    if (known) return known;
    const n = (versions.get(g.id) ?? 0) + 1;
    versions.set(g.id, n);
    const suffix = n > 1 ? `-v${n}` : "";
    const id = g.id + suffix;
    made.set(key, id);
    let selected = 0;
    const options: string[] = [];
    for (const o of g.options) {
      const option = used.has(o.id + suffix) ? `${o.id}-${id}` : o.id + suffix;
      used.add(option);
      options.push(option);
      // Only as many ticked to start with as may be chosen.
      const ticked = o.selected && selected < g.max;
      if (ticked) selected++;
      const before = theirRaw.get(option);
      items.push({
        id: option,
        title: say(o.name),
        price_info: { price: o.cents, overrides: [] },
        quantity_info: { quantity: { max_permitted: 1, default_quantity: ticked ? 1 : 0 } },
        tax_info: cleanTax(before?.tax_info) ?? tax,
        ...(soldOut(before, now) ? { suspension_info: before.suspension_info } : {}),
      });
    }
    groups.push({
      id,
      title: say(g.name),
      quantity_info: { quantity: { min_permitted: Math.min(g.min, g.max), max_permitted: g.max } },
      modifier_options: options.map((option) => ({ type: "ITEM", id: option })),
    });
    return id;
  };

  for (const o of itemsIn(categories)) {
    const before = pairs.get(o.id);
    const photo = o.photo ?? before?.photo ?? null;
    items.push({
      id: o.id,
      ...(o.sku ? { external_data: o.sku } : {}),
      title: say(o.name),
      ...(o.description ? { description: say(o.description) } : {}),
      ...(photo ? { image_url: photo } : {}),
      price_info: { price: o.cents, overrides: [] },
      tax_info: cleanTax(before?.raw.tax_info) ?? tax,
      modifier_group_ids: { ids: o.groups.map(groupId), overrides: [] },
      ...(before?.raw.dish_info ? { dish_info: before.raw.dish_info } : {}),
      ...(before && soldOut(before.raw, now) ? { suspension_info: before.raw.suspension_info } : {}),
    });
  }
  return {
    menus: [{ id: "our-menu", title: say(title), service_availability: hours, category_ids: categories.map((c) => c.id) }],
    categories: categories.map((c) => ({ id: c.id, title: say(c.title), entities: c.items.map((i) => ({ type: "ITEM", id: i.id })) })),
    items,
    modifier_groups: groups,
    ...(current?.display_options ? { display_options: current.display_options } : {}),
  };
}

// ---------- One item at a time ----------
// Uber's shapes: developer.uber.com/docs/eats/references/api/v2/post-eats-stores-storeid-menus-items-itemid
// The items on the store's menu on Uber, each with our price for it. ours is null for an item that wasn't published from
// here: we can't say what it should cost.
export type ItemOnUber = { id: string; name: string; cents: number; ours: number | null; soldOut: boolean };
export function itemsOnUber(categories: OurCategory[], current: Json, now = Date.now()): ItemOnUber[] {
  const ours = new Map(itemsIn(categories).map((o) => [o.id, o.cents]));
  return theirItems(current).map((t) => ({ id: t.id, name: t.name || "Unnamed item", cents: t.cents, ours: ours.get(t.id) ?? null, soldOut: soldOut(t.raw, now) }));
}

// Sold out lasts until three the next morning in South Africa (UTC+2, no summer time), so it's back for the next day.
export function soldOutUntil(now = Date.now()): number {
  const day = 86400000, three = 3600000; // 03:00 in South Africa is 01:00 UTC
  return (Math.floor((now - three) / day) * day + day + three) / 1000;
}
export const priceChange = (cents: number) => ({ price_info: { price: cents, overrides: [] } });
// A time in the past puts the item back on sale.
export const stockChange = (isSoldOut: boolean, now = Date.now()) => ({
  suspension_info: { suspension: isSoldOut ? { suspend_until: soldOutUntil(now), reason: "Sold out" } : { suspend_until: 0, reason: "" }, overrides: [] },
});

// ---------- What would change ----------
export type Changes = {
  added: { name: string; cents: number }[];
  removed: { name: string; cents: number }[];
  changed: { name: string; was: string | null; price: [number, number] | null; description: boolean; choices: boolean }[];
  unchanged: number;
  noPhoto: string[];
  noCode: string[];
  soldOut: string[];
};

export function changesTo(categories: OurCategory[], current: Json, now = Date.now()): Changes {
  const { pairs, left } = pairUp(categories, theirItems(current));
  const out: Changes = { added: [], removed: left.map((t) => ({ name: t.name || "Unnamed item", cents: t.cents })), changed: [], unchanged: 0, noPhoto: [], noCode: [], soldOut: [] };
  for (const o of itemsIn(categories)) {
    const t = pairs.get(o.id);
    if (!o.photo && !t?.photo) out.noPhoto.push(o.name);
    if (!o.sku) out.noCode.push(o.name);
    if (!t) { out.added.push({ name: o.name, cents: o.cents }); continue; }
    if (soldOut(t.raw, now)) out.soldOut.push(o.name);
    const change = {
      name: o.name,
      was: t.name === o.name ? null : t.name,
      price: t.cents === o.cents ? null : [t.cents, o.cents] as [number, number],
      description: t.description !== o.description,
      choices: t.choices !== choicesLine(o.groups),
    };
    if (change.was !== null || change.price || change.description || change.choices) out.changed.push(change);
    else out.unchanged++;
  }
  return out;
}

async function sha256(value: unknown): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value))));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Our menu as published, to tell later whether it has changed since.
export const menuKey = (categories: OurCategory[]) => sha256(categories);
// Exactly what an admin was shown. Publishing needs it back, so nothing goes out that nobody looked at.
export const previewKey = (categories: OurCategory[], changes: Changes, hours: Hours | null) => sha256([categories, changes, hours]);
