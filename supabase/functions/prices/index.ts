// Sends the product list's prices out to the other systems. Signed-in admins only (deploy with verify_jwt off: the
// session is checked below). Called by Products in /admin.
//   yoco_preview  what would change on the Yoco till: each product's till price (or its price) against Yoco's
//   yoco_send     sends the chosen SKUs' prices to Yoco, an item at a time, and reads each back to check it
// The website needs nothing sent: it reads the product list itself. Xero, Uber Eats and Mr D come later.
import { adminClient, BRANDS, getApiKey, syncItem, YocoError, yocoJson } from "../_shared/yoco.ts";
import { CORS, reply } from "../_shared/orders.ts";
import { CantSend, type Change, checkUpdate, itemUpdate, planPrices, type Product, type Variant } from "../_shared/yoco-prices.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.95.0";

const MAX_ITEMS = 60; // a send at a time, so it finishes well inside the function's time limit
const EXPAND = "expand=category&expand=location_availability&expand=price_overrides";

async function all<T>(db: SupabaseClient, table: string, columns: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select(columns).range(from, from + 999);
    if (error) throw new Error(`Couldn't read ${table}.`);
    out.push(...(data as T[]));
    if ((data ?? []).length < 1000) return out;
  }
}

async function plan(db: SupabaseClient) {
  const [products, variants] = await Promise.all([
    all<Product>(db, "products", "sku, name, kind, price, till_price, is_active"),
    db.from("yoco_catalogue").select("yoco_id, item_id, name, option_label, sku, price, is_deleted").eq("kind", "variant")
      .then((r) => { if (r.error) throw new Error("Couldn't read the Yoco items."); return r.data as Variant[]; }),
  ]);
  return planPrices(products, variants);
}

// Replaces one Yoco item with the new prices, then reads it back. Returns what went wrong, or null.
async function sendItem(key: string, itemId: string, prices: Map<string, number>): Promise<string | null> {
  const path = `/v1/items/${encodeURIComponent(itemId)}`;
  const before = await yocoJson(key, `${path}?${EXPAND}`);
  let body;
  try {
    body = itemUpdate(before, prices);
  } catch (e) {
    if (e instanceof CantSend) return e.message;
    throw e;
  }
  await yocoJson(key, path, { method: "PUT", body: JSON.stringify(body) });
  const after = await yocoJson(key, `${path}?${EXPAND}`);
  return checkUpdate(before, after, prices);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply({ ok: false, error: "Use POST." }, 405);

  const db = adminClient();
  const session = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth, error: authError } = session ? await db.auth.getUser(session) : { data: null, error: true };
  if (authError || !auth?.user) return reply({ ok: false, error: "Please sign in again." }, 401);
  const { data: admin } = await db.from("admins").select("user_id").eq("user_id", auth.user.id).maybeSingle();
  if (!admin) return reply({ ok: false, error: "This account isn't an admin." }, 403);

  const body = await req.json().catch(() => ({}));
  try {
    switch (body.action) {
      case "yoco_preview":
        return reply({ ok: true, ...await plan(db) });

      case "yoco_send": {
        const wanted = new Set((Array.isArray(body.skus) ? body.skus : []).map(String));
        const { changes } = await plan(db);
        const chosen = changes.filter((c) => wanted.has(c.sku));
        if (!chosen.length) return reply({ ok: false, error: "Nothing to send: Yoco already has these prices. Check again." });
        // Both brands share one Yoco account.
        const { key } = await getApiKey(db, BRANDS[0]);
        if (!key) return reply({ ok: false, error: "Yoco isn't connected. Add the API key in Settings." });

        const byItem = new Map<string, Change[]>();
        for (const c of chosen) byItem.set(c.itemId, [...(byItem.get(c.itemId) ?? []), c]);
        const results: { sku: string; name: string; error: string | null }[] = [];
        let left = 0;
        for (const [itemId, list] of byItem) {
          if (results.length >= MAX_ITEMS) { left += list.length; continue; }
          let error: string | null;
          try {
            error = await sendItem(key, itemId, new Map(list.map((c) => [c.variantId, Math.round(c.to * 100)])));
          } catch (e) {
            if (!(e instanceof YocoError)) throw e;
            error = e.status === 403
              ? "Yoco's API key can't change items. Make one with catalogue write access in Yoco, and save it in Settings."
              : e.message;
          }
          // Our copy of Yoco follows, so the Products check and the kitchen's quick-add see the new price.
          if (!error) for (const b of BRANDS) await syncItem(db, b, key, itemId).catch(() => {});
          for (const c of list) results.push({ sku: c.sku, name: c.name, error });
          if (error?.startsWith("Yoco's API key")) break;
        }
        console.log(JSON.stringify({ action: "yoco_send", by: auth.user.id, sent: results.filter((r) => !r.error).length, failed: results.filter((r) => r.error).length }));
        return reply({ ok: true, results, left });
      }

      default:
        return reply({ ok: false, error: "Unknown action." }, 400);
    }
  } catch (e) {
    console.error(JSON.stringify({ action: body.action, outcome: "failed", reason: (e as Error).message }));
    return reply({ ok: false, error: (e as Error).message || "Something went wrong. Try again in a moment." }, 500);
  }
});
