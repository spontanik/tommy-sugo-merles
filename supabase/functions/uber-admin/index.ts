// Called by the Uber Eats card in each brand's Settings in /admin. Signed-in admins only (deploy with verify_jwt off: the
// session is checked below). Each brand has its own connection: this saves its Uber app, links its stores and publishes its
// menu to them. The app's secret and the tokens are kept in Vault and never sent back.
import { adminClient, BRANDS, getSecret, setSecret } from "../_shared/yoco.ts";
import { CORS, reply } from "../_shared/orders.ts";
import {
  checkApp, clearMenu, exchangeMerchantCode, linkStore, listStores, merchantSignInUrl, pauseStore, prepMinutes, previewMenu, publishMenu,
  readOurMenu, removeStore, sendItemPrice, sendItemStock, storeConnection, storeItems, storeStatus, UBER_REDIRECT, uberConnection, UberError,
} from "../_shared/uber.ts";
import { menuKey } from "../_shared/uber-menu.ts";

const STATE_MINUTES = 15;
const MERCHANT_MINUTES = 60;
const WEBHOOK_URL = Deno.env.get("SUPABASE_URL") + "/functions/v1/uber-webhook";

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
  // Uber's sign-in comes back with only its state, which names the brand it was started for.
  const brand = body.action === "finish" ? String(body.state ?? "").split("-")[1] : String(body.brand ?? "");
  if (!BRANDS.includes(brand)) return reply({ ok: false, error: "Choose Tommy Sugo or Merle's." }, 400);
  const otherBrand = BRANDS.find((b) => b !== brand)!;
  const update = async (changes: object) => {
    const { error } = await db.from("uber_connection").update(changes).eq("brand", brand);
    if (error) throw new Error("Couldn't save the Uber Eats connection.");
  };
  // The store owner's sign-in, while it's fresh. An old one is thrown away.
  const merchantToken = async (until: string | null) => {
    if (!until) return null;
    if (Date.parse(until) > Date.now()) return await getSecret(db, brand, "uber_merchant_token");
    await setSecret(db, brand, "uber_merchant_token", null);
    await update({ merchant_until: null });
    return null;
  };
  // Adds the stores Uber lists. When both brands use one app it lists both brands' stores: ones the other brand has stay there.
  const addStores = async (stores: { store_id: string; name: string }[]) => {
    const others = await db.from("uber_stores").select("store_id").eq("brand", otherBrand);
    if (others.error) throw new Error("Couldn't read the stores: " + others.error.message);
    const taken = new Set(others.data.map((s) => s.store_id));
    const ours = stores.filter((s) => !taken.has(s.store_id));
    if (ours.length) {
      const { error } = await db.from("uber_stores").upsert(ours.map((s) => ({ ...s, brand })), { onConflict: "store_id" });
      if (error) throw new Error("Couldn't save the stores: " + error.message);
    }
    return { found: ours.length, elsewhere: stores.length - ours.length };
  };
  const sameApp = (a: { client_id: string | null; environment: string }, b: { client_id: string | null; environment: string }) =>
    !!a.client_id && a.client_id === b.client_id && a.environment === b.environment;
  const ourStore = async () => {
    const { data, error } = await db.from("uber_stores").select("store_id, name, brand, linked_at, menu_markup")
      .eq("store_id", String(body.storeId ?? "")).eq("brand", brand).maybeSingle();
    if (error) throw new Error("Couldn't read the store: " + error.message);
    if (!data) throw new Error("That store isn't listed here any more. Look for stores again.");
    return data;
  };
  const markup = () => {
    const given = String(body.markup ?? "").trim() || "0";
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(given) || Number(given) > 100) throw new Error("The markup is a percentage from 0 to 100.");
    return Number(given);
  };

  try {
    switch (body.action) {
      case "status": {
        const [c, other] = await Promise.all([uberConnection(db, brand), uberConnection(db, otherBrand)]);
        const [secret, merchant, stores, problems, unmatched] = await Promise.all([
          getSecret(db, brand, "uber_client_secret"),
          merchantToken(c.merchant_until),
          db.from("uber_stores").select("store_id, name, brand, linked_at, menu_markup, menu_published_at, menu_key").eq("brand", brand).order("name"),
          db.from("uber_events").select("event_type, outcome, received_at").eq("brand", brand).is("handled_at", null)
            .gte("received_at", new Date(Date.now() - 7 * 86400000).toISOString()).order("received_at", { ascending: false }).limit(5),
          db.from("order_lines").select("name, sku").eq("kind", "platform").eq("brand", brand).is("variant_id", null).order("id", { ascending: false }).limit(200),
        ]);
        if (stores.error || problems.error || unmatched.error) throw new Error("Couldn't read the Uber Eats connection.");
        // Whether our menu has changed since it was last published to each store.
        const ours = stores.data.some((s) => s.menu_key) ? await readOurMenu(db) : null;
        const listed = await Promise.all(stores.data.map(async ({ menu_key, ...s }) => ({
          ...s,
          menu_changed: !!(ours && menu_key) && menu_key !== await menuKey(ours(s.brand, Number(s.menu_markup)).categories),
        })));
        // The item without its options, once each.
        const names = [...new Map(unmatched.data.map((l) => [l.name.split(" · ")[0], l.sku])).entries()];
        return reply({
          ok: true,
          environment: c.environment,
          clientId: c.client_id,
          hasSecret: !!secret,
          redirectUri: UBER_REDIRECT,
          webhookUrl: WEBHOOK_URL,
          signedIn: !!merchant,
          lastEventAt: c.last_event_at,
          stores: listed,
          // Only then can the other brand's connection reach this one's stores.
          canMove: sameApp(c, other),
          problems: problems.data,
          unmatched: names.slice(0, 20).map(([name, sku]) => ({ name, sku })),
        });
      }

      case "save_app": {
        const environment = body.environment === "production" ? "production" : "sandbox";
        const clientId = String(body.clientId ?? "").trim();
        const secret = String(body.clientSecret ?? "").trim();
        if (!/^[A-Za-z0-9_-]{16,100}$/.test(clientId)) return reply({ ok: false, error: "That doesn't look like an Uber client ID." });
        if (secret && !/^[\x21-\x7e]{16,200}$/.test(secret)) return reply({ ok: false, error: "That doesn't look like an Uber client secret." });
        const unchanged = sameApp(await uberConnection(db, brand), { client_id: clientId, environment });
        if (!secret && (!unchanged || !(await getSecret(db, brand, "uber_client_secret")))) {
          return reply({ ok: false, error: "Add the app's client secret too." });
        }
        if (secret) await setSecret(db, brand, "uber_client_secret", secret);
        // The old tokens belong to the old app or secret, and test stores don't exist in the live one.
        await setSecret(db, brand, "uber_access_token", null);
        await setSecret(db, brand, "uber_merchant_token", null);
        await update({ environment, client_id: clientId, token_expires_at: null, merchant_until: null });
        if (!unchanged) {
          const { error } = await db.from("uber_stores").delete().eq("brand", brand);
          if (error) throw new Error("Couldn't clear the old app's stores.");
        }
        // Say straight away if Uber doesn't take them.
        await checkApp(db, brand);
        return reply({ ok: true });
      }

      case "find_stores":
        return reply({ ok: true, ...await addStores(await listStores(db, brand)) });

      case "start": {
        // The address to send the store owner to. Uber sends them back to the admin page with a code and this state.
        const c = await uberConnection(db, brand);
        if (!c.client_id) return reply({ ok: false, error: "Save the Uber app first." });
        const state = `uber-${brand}-` + Array.from(crypto.getRandomValues(new Uint8Array(24))).map((b) => b.toString(16).padStart(2, "0")).join("");
        await update({ pending_state: state, pending_by: auth.user.id, pending_until: new Date(Date.now() + STATE_MINUTES * 60000).toISOString() });
        return reply({ ok: true, url: merchantSignInUrl(c, state) });
      }

      case "finish": {
        const code = String(body.code ?? ""), state = String(body.state ?? "");
        const c = await uberConnection(db, brand);
        if (!state || state !== c.pending_state || c.pending_by !== auth.user.id || !c.pending_until || Date.parse(c.pending_until) < Date.now()) {
          return reply({ ok: false, error: "That Uber sign-in has expired or was started elsewhere. Press Sign in to Uber Eats again." });
        }
        await update({ pending_state: null, pending_by: null, pending_until: null });
        if (!/^[\x21-\x7e]{6,2000}$/.test(code)) return reply({ ok: false, error: "Uber didn't send back a sign-in code." });
        const { token } = await exchangeMerchantCode(db, c, code);
        await setSecret(db, brand, "uber_merchant_token", token);
        await update({ merchant_until: new Date(Date.now() + MERCHANT_MINUTES * 60000).toISOString() });
        return reply({ ok: true, ...await addStores(await listStores(db, brand, token)) });
      }

      case "link_store": {
        const { store_id: id } = await ourStore();
        const c = await uberConnection(db, brand);
        await linkStore(db, brand, id, await merchantToken(c.merchant_until));
        const linked = await db.from("uber_stores").update({ linked_at: new Date().toISOString() }).eq("store_id", id);
        if (linked.error) throw new Error("The store is linked, but that couldn't be saved here: " + linked.error.message);
        return reply({ ok: true });
      }

      case "move_store": {
        // To the other brand, when one app lists both brands' stores. What was published here was this brand's menu.
        const store = await ourStore();
        if (store.linked_at) return reply({ ok: false, error: "Unlink the store before moving it." });
        if (!sameApp(await uberConnection(db, brand), await uberConnection(db, otherBrand))) {
          return reply({ ok: false, error: "The brands use different Uber apps, so a store can't move between them." });
        }
        const { error } = await db.from("uber_stores").update({ brand: otherBrand, menu_published_at: null, menu_key: null }).eq("store_id", store.store_id);
        if (error) throw new Error("Couldn't move the store: " + error.message);
        return reply({ ok: true });
      }

      case "unlink_store": {
        const { store_id: id } = await ourStore();
        await pauseStore(db, brand, id);
        const { error } = await db.from("uber_stores").update({ linked_at: null }).eq("store_id", id);
        if (error) throw new Error("Uber stopped sending orders, but that couldn't be saved here: " + error.message);
        return reply({ ok: true });
      }

      case "store_check": {
        // What Uber says about the store. Only reads. Each part can fail by itself: a test app can't see everything.
        const { store_id: id } = await ourStore();
        const ask = async <T>(what: Promise<T>) => {
          try { return { value: await what }; } catch (e) { return { error: (e as Error).message }; }
        };
        const [connection, status, prep] = await Promise.all([
          ask(storeConnection(db, brand, id)), ask(storeStatus(db, brand, id)), ask(prepMinutes(db, brand, id)),
        ]);
        return reply({ ok: true, connection, status, prep });
      }

      case "remove_store": {
        const { store_id: id } = await ourStore();
        const token = await merchantToken((await uberConnection(db, brand)).merchant_until);
        if (!token) return reply({ ok: false, error: "Uber only lets the store's owner do this. Press Sign in to Uber Eats first, then try again." });
        // Once our app is off the store, it can't tell Uber about an order any more.
        const busy = await db.from("orders").select("id").eq("brand", brand).not("platform_order_id", "is", null)
          .in("status", ["received", "preparing", "ready"]).limit(1);
        if (busy.error) throw new Error("Couldn't check for orders in the kitchen: " + busy.error.message);
        if (busy.data.length) return reply({ ok: false, error: "There's still an Uber Eats order for this brand in the kitchen. Finish it first." });
        try {
          await removeStore(db, brand, id, token);
        } catch (e) {
          // Already off it, so only our own list is behind.
          if (!(e instanceof UberError) || e.status !== 404) throw e;
        }
        const { error } = await db.from("uber_stores").delete().eq("store_id", id).eq("brand", brand);
        if (error) throw new Error("Our app is off the store on Uber, but that couldn't be saved here: " + error.message);
        return reply({ ok: true });
      }

      case "menu_preview":
        return reply({ ok: true, ...await previewMenu(db, await ourStore(), markup()) });

      case "menu_publish": {
        const times = { open: String(body.open ?? ""), close: String(body.close ?? "") };
        return reply({ ok: true, ...await publishMenu(db, await ourStore(), markup(), String(body.key ?? ""), times, auth.user.id) });
      }

      case "menu_clear":
        return reply({ ok: true, ...await clearMenu(db, await ourStore(), markup(), String(body.key ?? ""), auth.user.id) });

      // One item at a time, without sending the whole menu. Prices are ours at the markup the menu was published with.
      case "items": {
        const store = await ourStore();
        return reply({ ok: true, items: await storeItems(db, store, Number(store.menu_markup)) });
      }

      case "item_price": {
        const store = await ourStore();
        return reply({ ok: true, items: await sendItemPrice(db, store, Number(store.menu_markup), String(body.itemId ?? "")) });
      }

      case "item_stock": {
        const store = await ourStore();
        return reply({ ok: true, items: await sendItemStock(db, store, Number(store.menu_markup), String(body.itemId ?? ""), body.soldOut === true) });
      }

      default:
        return reply({ ok: false, error: "Unknown action." }, 400);
    }
  } catch (e) {
    return reply({ ok: false, error: (e as Error).message || "Something went wrong." });
  }
});
