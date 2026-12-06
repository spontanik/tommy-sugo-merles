// Pure logic for the kitchen display, with no Deno or network dependencies so it can be tested on its own.

import type { ModifierGroup } from "./yoco-catalogue.ts";

export class KitchenError extends Error {}

export const PLATFORMS = ["mr_d", "uber_eats"] as const;
export type Platform = typeof PLATFORMS[number];
export const CHANNEL_LABELS: Record<string, string> = { website: "Website", mr_d: "Mr D", uber_eats: "Uber Eats" };

// The kitchen's steps, forwards and back (back undoes a mis-tap). Collected has its own action: a website customer
// gives their collection code, a platform's driver doesn't.
export const FORWARD: Record<string, { from: string; at: string }> = {
  preparing: { from: "received", at: "preparing_at" },
  ready: { from: "preparing", at: "ready_at" },
};
export const BACK: Record<string, { to: string; clear: string }> = {
  preparing: { to: "received", clear: "preparing_at" },
  ready: { to: "preparing", clear: "ready_at" },
};

const MAX_LINES = 40;
const MAX_QTY = 20;

export type QuickLine = { variantId: string; qty: number; modifierIds?: string[] };

export type CatalogueRow = {
  yoco_id: string;
  kind: string;
  sku: string | null;
  name: string;
  option_label: string | null;
  price: number | string | null;
  is_available: boolean;
  modifier_groups: ModifierGroup[] | null;
};

export type QuickPricedLine = {
  position: number;
  brand: string;
  kind: "catalogue";
  item_id: null;
  sku: string | null;
  name: string;
  qty: number;
  unit_price: number;
  variant_id: string;
  modifier_ids: string[];
};

const cents = (rand: number | string | null) => Math.round(Number(rand ?? 0) * 100);

// The platform's order number as the staff typed it: letters, digits, spaces, # and -.
export function cleanRef(value: unknown): string {
  const ref = String(value ?? "").trim().replace(/\s+/g, " ").replace(/^#\s*/, "");
  if (!ref) throw new KitchenError("Type the platform's order number.");
  if (!/^[A-Za-z0-9][A-Za-z0-9 #-]{0,39}$/.test(ref)) throw new KitchenError("That order number has characters we can't use.");
  return ref;
}

// Short free text: the customer's name or a note for the kitchen.
export function cleanText(value: unknown, max: number): string | null {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  return text ? text.slice(0, max) : null;
}

// Prices a quick-add order from the Yoco catalogue rows. The prices are ours, not the platform's: they're there so
// the kitchen and the reports have the item and its options, keyed by the SKU (the Xero item code).
export function priceQuickAdd(requested: QuickLine[], rows: CatalogueRow[], brand: string) {
  if (!Array.isArray(requested) || !requested.length) throw new KitchenError("Add at least one item.");
  if (requested.length > MAX_LINES) throw new KitchenError(`An order can have up to ${MAX_LINES} lines.`);
  const byId = new Map(rows.filter((r) => r.kind === "variant").map((r) => [r.yoco_id, r]));
  let totalCents = 0;
  const lines: QuickPricedLine[] = requested.map((line, position) => {
    if (!Number.isInteger(line?.qty) || line.qty < 1 || line.qty > MAX_QTY) {
      throw new KitchenError(`You can add up to ${MAX_QTY} of each item.`);
    }
    const row = byId.get(String(line.variantId));
    if (!row) throw new KitchenError("An item isn't in Yoco any more. Reload the screen and add it again.");
    if (!row.is_available) throw new KitchenError(`${row.name} is switched off in Yoco.`);

    const picked = [...new Set((line.modifierIds ?? []).map(String))];
    const groups = row.modifier_groups ?? [];
    const known = new Set(groups.flatMap((g) => g.modifiers.map((m) => m.id)));
    if (picked.some((id) => !known.has(id))) throw new KitchenError(`${row.name}'s options have changed. Reload the screen and add it again.`);

    let each = cents(row.price);
    const parts: string[] = row.option_label ? [row.option_label] : [];
    const chosenIds: string[] = [];
    for (const group of groups) {
      let chosen = group.modifiers.filter((m) => picked.includes(m.id));
      // A fixed part (a combo's schnitz, say) has exactly the choices it needs: they're taken without asking.
      if (chosen.length < group.min && group.modifiers.length === group.min) chosen = group.modifiers;
      if (chosen.length < group.min || (group.max !== null && chosen.length > group.max)) {
        throw new KitchenError(`${row.name}: check the choice for ${group.name}.`);
      }
      for (const m of chosen) {
        each += cents(m.price);
        chosenIds.push(m.id);
        if (Number(m.price) || !m.selected) parts.push(m.name);
      }
    }
    totalCents += each * line.qty;
    return {
      position,
      brand,
      kind: "catalogue",
      item_id: null,
      sku: row.sku,
      name: row.name + (parts.length ? " · " + parts.join(", ") : ""),
      qty: line.qty,
      unit_price: each / 100,
      variant_id: row.yoco_id,
      modifier_ids: chosenIds,
    };
  });
  return { lines, totalCents };
}
