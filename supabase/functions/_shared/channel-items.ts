// Pure logic for the items on the Uber Eats and Mr D menus: reading Mr D's from typed lines, and finding which product
// an item is. No Deno or network dependencies so it can be tested on its own.

export type Channel = "uber_eats" | "mr_d";
export const CHANNELS: Record<Channel, string> = { uber_eats: "Uber Eats", mr_d: "Mr D" };

export type ChannelItem = {
  id: number;
  channel: Channel;
  brand: string;
  store_id: string;
  item_id: string;
  code: string | null;
  name: string;
  price: number | null;
  sku: string | null;
};

const MAX_LINES = 300;
const key = (name: string) => name.toLowerCase().replace(/\s+/g, " ").trim();

// Mr D's menu as an admin types or pastes it: one item per line with its price last, "Margherita Large R140". The words
// in problems name the line, so it can be put right.
export function parseMenuText(text: string) {
  const items: { item_id: string; name: string; price: number }[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > MAX_LINES) return { items, problems: [`That's more than ${MAX_LINES} lines.`] };
  for (const line of lines) {
    const m = line.match(/^(.*?\S)[\s|,;:–-]+R?\s?(\d{1,6}(?:[.,]\d{1,2})?)$/i);
    const name = m?.[1].replace(/[\s|,;:–-]+$/, "").replace(/\s+/g, " ") ?? "";
    if (!m || !name) { problems.push(`No name and price in “${line.slice(0, 60)}”.`); continue; }
    if (name.length > 120) { problems.push(`The name is too long: “${name.slice(0, 60)}…”.`); continue; }
    const id = key(name);
    if (seen.has(id)) { problems.push(`“${name}” is there twice.`); continue; }
    seen.add(id);
    items.push({ item_id: id, name, price: Number(m[2].replace(",", ".")) });
  }
  return { items, problems };
}

// ---------- Which product an item probably is ----------
// The names differ between menus ("Hawaiin", "Pizza - Hawain Large"), so this compares pairs of letters, leaving out what
// every pizza has in common. Only a suggestion: an admin confirms it.
const letters = (s: string) => s.normalize("NFD").toLowerCase().replace(/\b(pizza|pasta|large|medium|small)\b/g, "").replace(/[^a-z0-9]/g, "");
function alike(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const pairs = (s: string) => Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2));
  const left = pairs(a), right = pairs(b), all = left.length + right.length;
  let both = 0;
  for (const p of left) {
    const at = right.indexOf(p);
    if (at >= 0) { both++; right.splice(at, 1); }
  }
  return all ? 2 * both / all : 0;
}

type Candidate = { sku: string; brand: string | null; name: string; family: string | null; kind: string; price: number | null; is_active: boolean };

export function suggestProduct(item: Pick<ChannelItem, "name" | "price" | "brand">, products: Candidate[]): string | null {
  const name = letters(item.name);
  const away = (p: Candidate) => Math.abs((p.price ?? 0) - (item.price ?? 0));
  const best = products
    .filter((p) => p.is_active && (p.kind === "item" || p.kind === "combo") && (p.brand === null || p.brand === item.brand))
    .map((p) => ({ p, score: Math.max(alike(name, letters(p.name)), alike(name, letters(p.family ?? ""))) }))
    .filter((x) => x.score >= 0.55)
    // Between the sizes of one pizza, the one with the nearest price.
    .sort((a, b) => b.score - a.score || away(a.p) - away(b.p))[0];
  return best?.p.sku ?? null;
}
