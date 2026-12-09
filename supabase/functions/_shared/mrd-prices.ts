// Pure logic for Mr D's prices. Mr D has no API, so this says what each product should cost there, compares it with
// Mr D's menu as it was typed in, and writes the list out the way the Mr D menu box in Settings reads it back.
// No Deno or network dependencies so it can be tested on its own.
import { uberCents } from "./uber-menu.ts";

export type MrdProduct = { sku: string; brand: string | null; name: string; kind: string; price: number | null; mrd_price?: number | null; is_active: boolean };
export type MrdItem = { id: number; name: string; price: number | null; sku: string | null; code?: string | null };
export type MrdRow = { sku: string; name: string; want: number; own: boolean; onMrd: { id: number; name: string; price: number | null }[]; status: "same" | "change" | "missing" };

// The price on Mr D: its own, or the price plus the markup, rounded to a whole rand like Uber Eats'.
export function mrdWant(p: Pick<MrdProduct, "price" | "mrd_price">, markup: number): number | null {
  if (p.mrd_price != null && Number(p.mrd_price) > 0) return Number(p.mrd_price);
  if (p.price === null || p.price === undefined) return null;
  return uberCents(p.price, markup) / 100;
}

const cents = (n: number | null | undefined) => (n === null || n === undefined ? null : Math.round(Number(n) * 100));

// Every product the brand sells (its own and the shared ones), what Mr D should charge, and what its menu says now.
export function mrdChecklist(products: MrdProduct[], items: MrdItem[], brand: string, markup: number) {
  const known = new Set(products.map((p) => p.sku));
  const productOf = (i: MrdItem) => i.sku ?? (i.code && known.has(i.code) ? i.code : null);
  const rows: MrdRow[] = [];
  for (const p of products) {
    if (!p.is_active || p.kind === "part" || (p.brand !== null && p.brand !== brand)) continue;
    const want = mrdWant(p, markup);
    if (want === null) continue;
    const onMrd = items.filter((i) => productOf(i) === p.sku).map((i) => ({ id: i.id, name: i.name, price: i.price === null ? null : Number(i.price) }));
    const status = !onMrd.length ? "missing" : onMrd.every((i) => cents(i.price) === cents(want)) ? "same" : "change";
    rows.push({ sku: p.sku, name: p.name, want, own: p.mrd_price != null, onMrd, status });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  const loose = items.filter((i) => !productOf(i)).map((i) => ({ id: i.id, name: i.name, price: i.price }));
  return { rows, loose };
}

const rands = (n: number) => "R" + n.toFixed(2).replace(/\.00$/, "");

// One line per product, "Pizza - Margarita Large R138": what to give Mr D, and what the Mr D menu box in Settings reads.
// An item already on Mr D keeps the name it has there, so pasting the list back keeps its link to the product.
export function mrdPriceList(rows: MrdRow[]): string {
  return rows.flatMap((r) => (r.onMrd.length ? r.onMrd.map((i) => i.name) : [r.name]).map((name) => `${name} ${rands(r.want)}`)).join("\n");
}
