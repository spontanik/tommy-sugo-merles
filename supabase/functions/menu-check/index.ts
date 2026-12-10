// Called by the Menu check in /admin. Signed-in admins only (deploy with verify_jwt off: the session is checked below).
// Compares the product list with Xero and Yoco by SKU, and with the Uber Eats and Mr D menus, and fills the product list
// the first time. It reads the other systems and never writes to them. Mr D's menu is typed in, and kept here.
import { adminClient } from "../_shared/yoco.ts";
import { CORS, reply } from "../_shared/orders.ts";
import { type ChannelItem, parseMenuText } from "../_shared/channel-items.ts";
import { refreshUberItems } from "../_shared/uber.ts";
import { refreshXeroItems, xeroConnected } from "../_shared/xero.ts";
import { importProducts, menuCheck, type Product, type XeroItem, type YocoRow } from "../_shared/menu-check.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.95.0";

async function all<T>(db: SupabaseClient, table: string, columns: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select(columns).range(from, from + 999);
    if (error) throw new Error(`Couldn't read ${table}.`);
    out.push(...(data as T[]));
    if ((data ?? []).length < 1000) return out;
  }
}

const YOCO_COLUMNS = "brand, yoco_id, kind, item_id, sku, name, option_label, category, price, is_available, is_deleted";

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
      case "check": {
        // With refresh, Xero's items and the Uber Eats menus are read again first. Yoco keeps its copy up to date by itself.
        const problems: string[] = [];
        const xeroOn = await xeroConnected(db);
        if (body.refresh) {
          await Promise.all([
            xeroOn ? refreshXeroItems(db).catch((e) => problems.push("Xero: " + (e as Error).message)) : null,
            refreshUberItems(db).then((p) => problems.push(...p)),
          ]);
        }
        const [products, xero, yoco, channelItems, yocoConn, xeroConn, stores] = await Promise.all([
          all<Product>(db, "products", "*"),
          all<XeroItem>(db, "xero_items", "*"),
          all<YocoRow>(db, "yoco_catalogue", YOCO_COLUMNS),
          all<ChannelItem & { synced_at: string }>(db, "channel_items", "*"),
          db.from("yoco_connections").select("brand, last_sync_at").order("brand"),
          db.from("xero_connection").select("tenant_name, last_sync_at").eq("id", true).single(),
          db.from("uber_stores").select("store_id, name, brand").order("name"),
        ]);
        const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
        const sources = { xero: xeroOn && xero.length > 0, yoco: yoco.length > 0 };
        const result = menuCheck(
          products.map((p) => ({ ...p, price: num(p.price) })),
          xero.map((x) => ({ ...x, sales_price: num(x.sales_price) })),
          yoco.map((y) => ({ ...y, price: num(y.price) })),
          channelItems.map((c) => ({ ...c, price: num(c.price) })),
          sources,
          new Map((stores.data ?? []).map((u) => [u.store_id, u.name])),
        );
        const menuOf = (channel: string, storeId: string) => channelItems.filter((c) => c.channel === channel && c.store_id === storeId);
        return reply({
          ok: true,
          sources,
          about: {
            xero: xeroConn.data?.tenant_name ? { name: xeroConn.data.tenant_name, at: xeroConn.data.last_sync_at } : null,
            yoco: (yocoConn.data ?? []).map((c) => ({ brand: c.brand, at: c.last_sync_at })),
uber: (stores.data ?? []).map((u) => {
              const menu = menuOf("uber_eats", u.store_id);
              return { id: u.store_id, name: u.name, brand: u.brand, items: menu.length, at: menu[0]?.synced_at ?? null };
            }),
            // Whole, so it can be edited.
            mrd: Object.fromEntries(["tommy", "merles"].map((b) => [b, menuOf("mr_d", b).sort((x, y) => x.id - y.id).map((c) => ({ name: c.name, price: num(c.price) }))])),
          },
          products: products.length,
          problems,
          ...result,
        });
      }

      case "import": {
        // Adds a product for every Xero item on a menu that isn't in the list yet. Existing products are left alone.
        const [xero, yoco, existing] = await Promise.all([
          all<XeroItem>(db, "xero_items", "*"),
          all<YocoRow>(db, "yoco_catalogue", YOCO_COLUMNS),
          all<{ sku: string }>(db, "products", "sku"),
        ]);
        if (!xero.length) return reply({ ok: false, error: "Connect Xero in Settings first, so its items can be read." });
        const have = new Set(existing.map((p) => p.sku));
        const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
        const fresh = importProducts(
          xero.map((x) => ({ ...x, sales_price: num(x.sales_price) })),
          yoco.map((y) => ({ ...y, price: num(y.price) })),
        ).filter((p) => !have.has(p.sku));
        if (fresh.length) {
          const { error } = await db.from("products").insert(fresh);
          if (error) throw new Error("Couldn't add the products: " + error.message);
        }
        return reply({ ok: true, added: fresh.length, kept: have.size });
      }

      case "link": {
        // Which product an item on Uber Eats or Mr D is. No SKU: none.
        const sku = body.sku ? String(body.sku) : null;
        const { data, error } = await db.from("channel_items").update({ sku }).eq("id", Number(body.id) || 0).select("id");
        if (error) return reply({ ok: false, error: error.code === "23503" ? "That product isn't in the list any more." : "Couldn't save the link." });
        if (!data.length) return reply({ ok: false, error: "That item isn't on the menu any more. Check again." });
        return reply({ ok: true });
      }

      case "save_mr_d": {
        // The brand's whole Mr D menu, as typed. Nothing is saved unless every line can be read.
        const brand = String(body.brand ?? "");
        if (!["tommy", "merles"].includes(brand)) return reply({ ok: false, error: "Choose a brand." });
        const { items, problems } = parseMenuText(String(body.text ?? ""));
        if (problems.length) return reply({ ok: false, error: problems.slice(0, 5).join(" ") + (problems.length > 5 ? ` And ${problems.length - 5} more.` : "") });
        const at = new Date().toISOString();
        if (items.length) {
          // sku isn't in the rows, so an item that stays keeps its link.
          const { error } = await db.from("channel_items")
            .upsert(items.map((i) => ({ ...i, channel: "mr_d", brand, store_id: brand, synced_at: at })), { onConflict: "channel,store_id,item_id" });
          if (error) throw new Error("Couldn't save the Mr D menu.");
        }
        const gone = await db.from("channel_items").delete().eq("channel", "mr_d").eq("store_id", brand).lt("synced_at", at);
        if (gone.error) throw new Error("The menu is saved, but the items that were taken off couldn't be removed.");
        return reply({ ok: true, items: items.length });
      }

      default:
        return reply({ ok: false, error: "Unknown action." }, 400);
    }
  } catch (e) {
    return reply({ ok: false, error: (e as Error).message || "Something went wrong." });
  }
});
