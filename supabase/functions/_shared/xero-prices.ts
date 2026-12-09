// Pure logic for sending the product list's prices to Xero's items: what would change, what to send, and checking what
// Xero kept. No Deno or network dependencies so it can be tested on its own.
//
// Xero's item is its default for invoices: the product's price (the website's), not the till's. Xero updates an item
// by its code, but doesn't say what happens to a sales account or tax type left out, so the sales details are sent
// whole, as Xero last gave them, with only the price changed. Afterwards the items are read again and compared.
import type { Product, XeroItem } from "./menu-check.ts";

export type XeroChange = { sku: string; name: string; from: number | null; to: number };
export type Problem = { sku: string; name: string; text: string };

const cents = (n: number | string | null | undefined) => (n === null || n === undefined ? null : Math.round(Number(n) * 100));

// Scopes as Xero granted them: changing items needs "accounting.settings", not only its ".read".
export const canWriteItems = (scopes: string | null | undefined) => (scopes ?? "").split(/\s+/).includes("accounting.settings");

export function planXero(products: Pick<Product, "sku" | "name" | "kind" | "price" | "is_active">[], items: XeroItem[]) {
  const byCode = new Map(items.map((x) => [x.code, x]));
  const changes: XeroChange[] = [], problems: Problem[] = [];
  for (const p of products) {
    if (!p.is_active || p.kind === "part" || p.price === null || p.price === undefined) continue;
    const x = byCode.get(p.sku);
    if (!x) {
      problems.push({ sku: p.sku, name: p.name, text: "Xero has no item with this code. Add it in Xero first." });
      continue;
    }
    if (!x.is_sold) {
      problems.push({ sku: p.sku, name: p.name, text: "It isn't marked as sold in Xero, so it has no sales price. Tick “I sell this item” in Xero first." });
      continue;
    }
    if (cents(x.sales_price) !== cents(p.price)) changes.push({ sku: p.sku, name: x.name ?? p.name, from: x.sales_price, to: Number(p.price) });
  }
  changes.sort((a, b) => a.sku.localeCompare(b.sku));
  return { changes, problems };
}

// What to send Xero for one item: its code and sales details as they were, with the new price.
export function xeroUpdate(x: XeroItem, price: number) {
  const sales: Record<string, unknown> = { UnitPrice: Number(price) };
  if (x.sales_account) sales.AccountCode = x.sales_account;
  if (x.tax_type) sales.TaxType = x.tax_type;
  return { ItemID: x.xero_id, Code: x.code, SalesDetails: sales };
}

// After sending: each item has the new price and nothing else that was read has moved. Returns code → problem.
export function checkXero(before: XeroItem[], after: XeroItem[], sent: Map<string, number>): Map<string, string> {
  const was = new Map(before.map((x) => [x.code, x]));
  const now = new Map(after.map((x) => [x.code, x]));
  const out = new Map<string, string>();
  for (const [code, price] of sent) {
    const a = was.get(code), b = now.get(code);
    if (!b) out.set(code, "Xero no longer has the item. Check it in Xero.");
    else if (cents(b.sales_price) !== cents(price)) out.set(code, "Xero didn't keep the new price. Check the item in Xero.");
    else if (a && (a.name !== b.name || a.description !== b.description || a.sales_account !== b.sales_account || a.tax_type !== b.tax_type || a.is_sold !== b.is_sold)) {
      out.set(code, "Xero changed more than the price. Check the item in Xero.");
    }
  }
  return out;
}
