// Sends the product list's prices out to the other systems. Signed-in admins only (deploy with verify_jwt off: the
// session is checked below). Called by Products in /admin.
//   yoco_preview  what would change on the Yoco till: each product's till price (or its price) against Yoco's
//   yoco_send     sends the chosen SKUs' prices to Yoco, an item at a time, and reads each back to check it
//   yoco_split    makes one size of a Yoco item into an item of its own
//   yoco_copy     makes a new Yoco item like an existing one, with its own name and price
//   xero_preview  reads Xero's items again, and lists where they differ from each product's price
//   xero_send     sends the chosen SKUs' prices to Xero's items, then reads them all again to check
//   mrd_list      what Mr D should charge for each of a brand's products, against Mr D's menu as typed in
//   mrd_markup    saves the brand's Mr D markup %
//   mrd_done      the ticked prices were changed on Mr D by hand: our copy of Mr D's menu says so
// The website needs nothing sent: it reads the product list itself. Uber Eats gets its prices when its menu is published.
import { adminClient, BRANDS, getApiKey, syncItem, YocoError, yocoJson } from "../_shared/yoco.ts";
import { CORS, reply } from "../_shared/orders.ts";
import { CantSend, checkUpdate, itemFromSize, itemLike, itemUpdate, planPrices, type Change, type Product, type Variant } from "../_shared/yoco-prices.ts";
import { postXeroItems, refreshXeroItems, xeroConnected, XeroError } from "../_shared/xero.ts";
import { canWriteItems, checkXero, planXero, xeroUpdate } from "../_shared/xero-prices.ts";
import type { XeroItem } from "../_shared/menu-check.ts";
import { type MrdItem, mrdChecklist, mrdPriceList, type MrdProduct } from "../_shared/mrd-prices.ts";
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
    // Each brand keeps a copy of the shared Yoco items, and the latest one counts.
    db.from("yoco_catalogue").select("yoco_id, item_id, name, option_label, sku, price, is_deleted").eq("kind", "variant")
      .order("synced_at", { ascending: false })
      .then((r) => { if (r.error) throw new Error("Couldn't read the Yoco items."); return r.data as Variant[]; }),
  ]);
  return planPrices(products, variants);
}

const XERO_COLUMNS = "code, xero_id, name, description, sales_price, sales_account, tax_type, is_sold, xero_updated_at";
const XERO_BATCH = 50;

// Xero's items, read again from Xero, and the product list compared with them.
async function planForXero(db: SupabaseClient) {
  await refreshXeroItems(db);
  const [products, items] = await Promise.all([
    all<Product>(db, "products", "sku, name, kind, price, till_price, is_active"),
    all<XeroItem>(db, "xero_items", XERO_COLUMNS),
  ]);
  return { items, ...planXero(products, items) };
}

// A brand's Mr D checklist: its markup, each product's Mr D price against Mr D's menu, and the list to give Mr D.
async function mrdFor(db: SupabaseClient, brand: string) {
  const [products, items, settings] = await Promise.all([
    all<MrdProduct>(db, "products", "sku, brand, name, kind, price, mrd_price, is_active"),
    db.from("channel_items").select("id, name, price, sku, code").eq("channel", "mr_d").eq("store_id", brand)
      .then((r) => { if (r.error) throw new Error("Couldn't read the Mr D menu."); return r.data as MrdItem[]; }),
    db.from("store_ordering").select("mrd_markup").eq("brand", brand).maybeSingle()
      .then((r) => { if (r.error) throw new Error("Couldn't read the Mr D markup."); return r.data; }),
  ]);
  const markup = Number(settings?.mrd_markup ?? 0);
  const { rows, loose } = mrdChecklist(products, items, brand, markup);
  return { markup, rows, loose, typedIn: items.length, list: mrdPriceList(rows) };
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

      case "yoco_split": {
        // One size of a Yoco item becomes an item of its own, so it can have its own SKU and product. Yoco's API won't
        // take the size off the old item: that's done in Yoco, and the website's link moves to the new item.
        const variantId = String(body.variantId ?? "");
        const { data: row, error } = await db.from("yoco_catalogue").select("item_id").eq("yoco_id", variantId).eq("is_deleted", false)
          .limit(1).maybeSingle();
        if (error) throw new Error("Couldn't read the Yoco items.");
        if (!row?.item_id) return reply({ ok: false, error: "That size isn't in our copy of Yoco. Sync Yoco first." });
        const { key } = await getApiKey(db, BRANDS[0]);
        if (!key) return reply({ ok: false, error: "Yoco isn't connected. Add the API key in Settings." });
        const item = await yocoJson(key, `/v1/items/${encodeURIComponent(row.item_id)}?${EXPAND}`);
        let create;
        try {
          create = itemFromSize(item, variantId);
        } catch (e) {
          if (e instanceof CantSend) return reply({ ok: false, error: e.message });
          throw e;
        }
        const made = await yocoJson(key, "/v1/items", { method: "POST", body: JSON.stringify(create) });
        const madeId = String(made?.id ?? "");
        console.log(JSON.stringify({ action: "yoco_split", by: auth.user.id, from: row.item_id, size: variantId, made: madeId }));
        if (!madeId) return reply({ ok: false, error: "Yoco didn't say it made the item. Check Yoco." });
        for (const b of BRANDS) await syncItem(db, b, key, madeId).catch(() => {});
        if (made?.default_price?.amount !== create.default_price?.amount) return reply({ ok: false, error: `Yoco made “${create.name}” with a different price. Check it in Yoco.` });
        return reply({ ok: true, name: create.name, itemId: madeId, variantId: String(made?.variants?.[0]?.id ?? "") });
      }

      case "yoco_copy": {
        const like = String(body.likeVariantId ?? "");
        const { data: row, error } = await db.from("yoco_catalogue").select("item_id").eq("yoco_id", like).eq("is_deleted", false).limit(1).maybeSingle();
        if (error) throw new Error("Couldn't read the Yoco items.");
        if (!row?.item_id) return reply({ ok: false, error: "That item isn't in our copy of Yoco. Sync Yoco first." });
        const { key } = await getApiKey(db, BRANDS[0]);
        if (!key) return reply({ ok: false, error: "Yoco isn't connected. Add the API key in Settings." });
        let create;
        try {
          create = itemLike(await yocoJson(key, `/v1/items/${encodeURIComponent(row.item_id)}?${EXPAND}`), String(body.name ?? ""), Math.round(Number(body.price) * 100));
        } catch (e) {
          if (e instanceof CantSend) return reply({ ok: false, error: e.message });
          throw e;
        }
        const made = await yocoJson(key, "/v1/items", { method: "POST", body: JSON.stringify(create) });
        const madeId = String(made?.id ?? "");
        console.log(JSON.stringify({ action: "yoco_copy", by: auth.user.id, like: row.item_id, made: madeId }));
        if (!madeId) return reply({ ok: false, error: "Yoco didn't say it made the item. Check Yoco." });
        for (const b of BRANDS) await syncItem(db, b, key, madeId).catch(() => {});
        return reply({ ok: true, itemId: madeId, variantId: String(made?.variants?.[0]?.id ?? ""), sku: made?.variants?.[0]?.sku ?? null, price: made?.default_price?.amount });
      }

      case "xero_preview":
      case "xero_send": {
        if (!(await xeroConnected(db))) return reply({ ok: false, error: "Xero isn't connected. Connect it in Settings." });
        const { data: conn } = await db.from("xero_connection").select("scopes").eq("id", true).single();
        const canWrite = canWriteItems(conn?.scopes);
        if (body.action === "xero_preview") {
          const { changes, problems } = await planForXero(db);
          return reply({ ok: true, changes, problems, canWrite });
        }
        if (!canWrite) {
          return reply({ ok: false, error: "The Xero connection can only read. Press Connect again on the Xero card in Settings, and allow it to change items." });
        }
        const wanted = new Set((Array.isArray(body.skus) ? body.skus : []).map(String));
        const { items, changes } = await planForXero(db);
        const chosen = changes.filter((c) => wanted.has(c.sku));
        if (!chosen.length) return reply({ ok: false, error: "Nothing to send: Xero already has these prices. Check again." });
        const byCode = new Map(items.map((x) => [x.code, x]));
        const results: { sku: string; name: string; error: string | null }[] = [];
        const sent = new Map<string, number>();
        for (let i = 0; i < chosen.length; i += XERO_BATCH) {
          const batch = chosen.slice(i, i + XERO_BATCH);
          try {
            await postXeroItems(db, batch.map((c) => xeroUpdate(byCode.get(c.sku)!, c.to)));
            for (const c of batch) sent.set(c.sku, c.to);
          } catch (e) {
            if (!(e instanceof XeroError)) throw e;
            for (const c of batch) results.push({ sku: c.sku, name: c.name, error: e.message });
          }
        }
        // Read everything again, so the check and the Products tab see what Xero has now.
        if (sent.size) {
          await refreshXeroItems(db);
          const after = await all<XeroItem>(db, "xero_items", XERO_COLUMNS);
          const wrong = checkXero(items, after, sent);
          for (const c of chosen) if (sent.has(c.sku)) results.push({ sku: c.sku, name: c.name, error: wrong.get(c.sku) ?? null });
        }
        console.log(JSON.stringify({ action: "xero_send", by: auth.user.id, sent: results.filter((r) => !r.error).length, failed: results.filter((r) => r.error).length }));
        return reply({ ok: true, results, left: 0 });
      }

      case "mrd_list":
      case "mrd_markup":
      case "mrd_done": {
        const brand = String(body.brand ?? "");
        if (!BRANDS.includes(brand)) return reply({ ok: false, error: "Choose Tommy Sugo or Merle's." });
        if (body.action === "mrd_markup") {
          const given = String(body.markup ?? "").trim() || "0";
          if (!/^\d{1,3}(\.\d{1,2})?$/.test(given) || Number(given) > 100) return reply({ ok: false, error: "The markup is a percentage from 0 to 100." });
          const { error } = await db.from("store_ordering").upsert({ brand, mrd_markup: Number(given) }, { onConflict: "brand" });
          if (error) throw new Error("Couldn't save the markup: " + error.message);
        }
        if (body.action === "mrd_done") {
          // Each ticked product's Mr D items now have its Mr D price.
          const wanted = new Set((Array.isArray(body.skus) ? body.skus : []).map(String));
          const { rows } = await mrdFor(db, brand);
          let n = 0;
          for (const r of rows.filter((r) => wanted.has(r.sku) && r.status === "change")) {
            const { error } = await db.from("channel_items").update({ price: r.want }).in("id", r.onMrd.map((i) => i.id));
            if (error) throw new Error("Couldn't save the Mr D prices: " + error.message);
            n++;
          }
          console.log(JSON.stringify({ action: "mrd_done", brand, by: auth.user.id, done: n }));
        }
        return reply({ ok: true, ...await mrdFor(db, brand) });
      }

      default:
        return reply({ ok: false, error: "Unknown action." }, 400);
    }
  } catch (e) {
    console.error(JSON.stringify({ action: body.action, outcome: "failed", reason: (e as Error).message }));
    return reply({ ok: false, error: (e as Error).message || "Something went wrong. Try again in a moment." }, 500);
  }
});
