// Talking to Uber Eats from the backend: signing in as the business's own Uber app, fetching orders, telling Uber what
// the kitchen did with them, and saving them as ours. Every call is written to uber_api_log.
// Each brand has its own Uber Eats account, so its own connection: brand says whose to use.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.95.0";
import { getSecret, setSecret } from "./yoco.ts";
import { changesTo, everyDay, hoursOf, itemsIn, itemsOnUber, menuKey, ourMenu, previewKey, priceChange, stockChange, theirItems, uberMenu } from "./uber-menu.ts";
import { DECLINE_REASONS, itemCodes, readOrder, stateOf } from "./uber-order.ts";
import { readConnection, readPrepMinutes, readStatus, type StoreConnection, type StoreStatus } from "./uber-store.ts";
import { type Hours as OurHours, uberHours, withHours } from "./store-hours.ts";

// Where Uber sends the store owner back after they allow access. It must be listed exactly like this in the Uber app.
export const UBER_REDIRECT = "https://admin.mmmunch.com/";
const SCOPES = "eats.store eats.order eats.store.orders.read";
const PAUSE_SCOPE = "eats.store.status.write";
const MERCHANT_SCOPE = "eats.pos_provisioning";

// A test app only works with Uber's sandbox addresses, and a live app only with the real ones.
const HOSTS: Record<string, { login: string; api: string }> = {
  sandbox: { login: "https://sandbox-login.uber.com", api: "https://test-api.uber.com" },
  production: { login: "https://auth.uber.com", api: "https://api.uber.com" },
};

export class UberError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

// deno-lint-ignore no-explicit-any
type Json = any;
type Connection = { brand: string; environment: string; client_id: string | null; token_expires_at: string | null };

export async function uberConnection(db: SupabaseClient, brand: string) {
  const { data, error } = await db.from("uber_connection").select("*").eq("brand", brand).single();
  if (error) throw new Error("Couldn't read the Uber Eats connection.");
  return data;
}

async function call(db: SupabaseClient, brand: string, method: string, url: string, init: RequestInit, timeout = 15000): Promise<Json> {
  const started = Date.now();
  let status: number | null = null;
  let failure: string | null = null;
  try {
    const res = await fetch(url, { ...init, method, redirect: "error", signal: AbortSignal.timeout(timeout) });
    status = res.status;
    const text = await res.text();
    let json: Json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) {
      const said = String(json?.message ?? json?.error_description ?? json?.error ?? "").slice(0, 200);
      failure = `Uber returned an error (${res.status}${said ? ": " + said : ""}).`;
      throw new UberError(failure, res.status);
    }
    return json;
  } catch (e) {
    if (!failure) failure = "Couldn't reach Uber: " + (e as Error).message;
    throw e instanceof UberError ? e : new UberError(failure);
  } finally {
    const { error } = await db.from("uber_api_log").insert({ brand, method, path: new URL(url).pathname, status, ms: Date.now() - started, error: failure });
    if (error) console.error(JSON.stringify({ uber: "couldn't log the call", reason: error.message }));
  }
}

async function tokenRequest(db: SupabaseClient, conn: Connection, params: Record<string, string>) {
  const secret = await getSecret(db, conn.brand, "uber_client_secret");
  if (!conn.client_id || !secret) throw new UberError("Save the Uber app's client ID and secret in Settings first.");
  const json = await call(db, conn.brand, "POST", HOSTS[conn.environment].login + "/oauth/v2/token", {
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: conn.client_id, client_secret: secret, ...params }).toString(),
  });
  if (!json?.access_token) throw new UberError("Uber's reply had no token in it.");
  return { token: String(json.access_token), expiresIn: Number(json.expires_in) || 3600 };
}

// The app's own token. It lasts 30 days and Uber limits how many can be made, so it's kept until a day before it lapses.
async function appToken(db: SupabaseClient, conn: Connection, renew = false) {
  if (!renew && conn.token_expires_at && Date.parse(conn.token_expires_at) > Date.now()) {
    const saved = await getSecret(db, conn.brand, "uber_access_token");
    if (saved) return saved;
  }
  const ask = (scope: string) => tokenRequest(db, conn, { grant_type: "client_credentials", scope });
  // Uber refuses the whole token when the app lacks one permission. Orders and menus mustn't stop because pausing isn't
  // allowed, so then it's left out, and asked for again a day later.
  const { token, expiresIn } = await ask(SCOPES + " " + PAUSE_SCOPE).catch(async (e) => {
    if (!(e instanceof UberError) || ![400, 403].includes(e.status)) throw e;
    const less = await ask(SCOPES);
    return { ...less, expiresIn: Math.min(less.expiresIn, 86400) };
  });
  await setSecret(db, conn.brand, "uber_access_token", token);
  const keep = Math.max(60, expiresIn > 2 * 86400 ? expiresIn - 86400 : expiresIn - 300);
  await db.from("uber_connection").update({ token_expires_at: new Date(Date.now() + keep * 1000).toISOString() }).eq("brand", conn.brand);
  return token;
}

async function api(db: SupabaseClient, brand: string, method: string, path: string, body?: object, merchantToken?: string, timeout?: number): Promise<Json> {
  const conn = await uberConnection(db, brand);
  const send = (token: string) => call(db, brand, method, HOSTS[conn.environment].api + path, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }, timeout);
  if (merchantToken) return await send(merchantToken);
  try {
    return await send(await appToken(db, conn));
  } catch (e) {
    // The saved token may have been revoked: try once more with a new one.
    if (!(e instanceof UberError) || e.status !== 401) throw e;
    return await send(await appToken(db, conn, true));
  }
}

// ---------- Linking stores ----------
export const checkApp = async (db: SupabaseClient, brand: string) => { await appToken(db, await uberConnection(db, brand), true); };

export function merchantSignInUrl(conn: Connection, state: string) {
  const url = new URL(HOSTS[conn.environment].login + "/oauth/v2/authorize");
  url.searchParams.set("client_id", conn.client_id ?? "");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", UBER_REDIRECT);
  url.searchParams.set("scope", MERCHANT_SCOPE);
  url.searchParams.set("state", state);
  return url.toString();
}

export const exchangeMerchantCode = (db: SupabaseClient, conn: Connection, code: string) =>
  tokenRequest(db, conn, { grant_type: "authorization_code", redirect_uri: UBER_REDIRECT, code });

// Every store the token can see, a page at a time. Uber's older address for the same list is tried when this one refuses.
export async function listStores(db: SupabaseClient, brand: string, merchantToken?: string): Promise<{ store_id: string; name: string }[]> {
  const found: Json[] = [];
  let page = "";
  for (let n = 0; n < 20; n++) {
    let json: Json;
    try {
      json = await api(db, brand, "GET", "/v1/delivery/stores?page_size=50" + (page ? "&next_page_token=" + encodeURIComponent(page) : ""), undefined, merchantToken);
    } catch (e) {
      if (n || !(e instanceof UberError) || ![403, 404].includes(e.status)) throw e;
      json = await api(db, brand, "GET", "/v1/eats/stores", undefined, merchantToken);
    }
    found.push(...(Array.isArray(json?.stores) ? json.stores : []));
    page = String(json?.pagination_data?.next_page_token ?? "");
    if (!page) break;
  }
  // With the owner's sign-in the new list leaves out a store our app isn't on yet, which is the one they came to add.
  // Uber's older list has every store they manage.
  if (merchantToken) {
    try {
      const older = await api(db, brand, "GET", "/v1/eats/stores", undefined, merchantToken);
      found.push(...(Array.isArray(older?.stores) ? older.stores : []));
    } catch (e) {
      if (!(e instanceof UberError) || !found.length) throw e;
    }
  }
  const stores = found
    .map((s: Json) => ({ store_id: String(s?.id ?? s?.store_id ?? ""), name: String(s?.name ?? "").slice(0, 120) }))
    .filter((s) => /^[A-Za-z0-9-]{8,64}$/.test(s.store_id));
  return [...new Map(stores.map((s) => [s.store_id, s])).values()];
}

// Makes our app the one that receives and answers the store's orders. A store has only one such app.
export async function linkStore(db: SupabaseClient, brand: string, storeId: string, merchantToken: string | null) {
  const settings = {
    is_order_manager: true,
    require_manual_acceptance: false,
    allowed_customer_requests: { allow_special_instruction_requests: true, allow_single_use_items_requests: true },
    webhooks_config: {
      webhooks_version: "1.0.0",
      schedule_order_webhooks: { is_enabled: true },
      order_release_webhooks: { is_enabled: false },
      delivery_status_webhooks: { is_enabled: false },
    },
  };
  const path = `/v1/eats/stores/${storeId}/pos_data`;
  if (merchantToken) await api(db, brand, "POST", path, settings, merchantToken);
  await api(db, brand, "PATCH", path, { ...settings, integration_enabled: true });
}

export const pauseStore = (db: SupabaseClient, brand: string, storeId: string) =>
  api(db, brand, "PATCH", `/v1/eats/stores/${storeId}/pos_data`, { integration_enabled: false });

// Takes our app off the store altogether. Uber only lets the store's owner do this, so it needs their sign-in.
export const removeStore = (db: SupabaseClient, brand: string, storeId: string, merchantToken: string) =>
  api(db, brand, "DELETE", `/v1/eats/stores/${storeId}/pos_data`, undefined, merchantToken);

// Uber's record of our app's connection to the store. Null when there isn't one.
export async function storeConnection(db: SupabaseClient, brand: string, storeId: string): Promise<StoreConnection | null> {
  const conn = await uberConnection(db, brand);
  try {
    return readConnection(await api(db, brand, "GET", `/v1/eats/stores/${storeId}/pos_data`), conn.client_id);
  } catch (e) {
    if (e instanceof UberError && e.status === 404) return null;
    throw e;
  }
}

// ---------- Opening, pausing and preparation time ----------
const storePath = (storeId: string) => `/v1/delivery/store/${storeId}`;

export async function storeStatus(db: SupabaseClient, brand: string, storeId: string): Promise<StoreStatus> {
  const status = readStatus(await api(db, brand, "GET", storePath(storeId) + "/status"));
  if (!status) throw new UberError("Uber's reply didn't say whether the store is open.");
  return status;
}

export const pauseOrders = (db: SupabaseClient, brand: string, storeId: string, until: string) =>
  api(db, brand, "POST", storePath(storeId) + "/update-store-status", { status: "OFFLINE", is_offline_until: until, reason: "Paused by the kitchen" });
export const openStore = (db: SupabaseClient, brand: string, storeId: string) =>
  api(db, brand, "POST", storePath(storeId) + "/update-store-status", { status: "ONLINE", reason: "Opened by the kitchen" });

export const prepMinutes = async (db: SupabaseClient, brand: string, storeId: string) =>
  readPrepMinutes(await api(db, brand, "GET", storePath(storeId)));
export const setPrepTime = (db: SupabaseClient, brand: string, storeId: string, seconds: number) =>
  api(db, brand, "POST", storePath(storeId) + "/update-store-prep-time", { default_prep_time: seconds });

// ---------- The menu ----------
const MENU_MS = 45000; // a whole menu takes Uber longer than an order
const menuPath = (storeId: string) => `/v2/eats/stores/${storeId}/menus`;

// The menu on Uber now. Null when the store has none.
async function fetchMenu(db: SupabaseClient, store: Store): Promise<Json> {
  try {
    return await api(db, store.brand, "GET", menuPath(store.store_id), undefined, undefined, MENU_MS);
  } catch (e) {
    if (e instanceof UberError && e.status === 404) return null;
    throw e;
  }
}

// What we sell online, read once. The menu for one store is made from it with ourMenu.
export async function readOurMenu(db: SupabaseClient) {
  const [items, sections, codes, products] = await Promise.all([
    db.from("menu_items").select("*"),
    db.from("sections").select("*").eq("kind", "menu"),
    db.from("yoco_catalogue").select("yoco_id, sku").eq("kind", "variant").not("sku", "is", null),
    db.from("products").select("sku, uber_price").eq("is_active", true).not("uber_price", "is", null),
  ]);
  if (items.error || sections.error || codes.error || products.error) throw new Error("Couldn't read our menu.");
  const skus = new Map<string, string | null>(codes.data.map((c) => [c.yoco_id, c.sku]));
  const uberBySku = new Map<string, number>(products.data.map((p) => [p.sku, Number(p.uber_price)]));
  return (brand: string, markup: number) => {
    const ofBrand = (r: Json) => r.brand === brand;
    return ourMenu(items.data.filter(ofBrand), sections.data.filter(ofBrand), skus, markup, uberBySku);
  };
}

type Store = { store_id: string; name: string; brand: string; linked_at: string | null };

// The brand's opening hours, set in the admin. Null until they're set.
export async function ourHours(db: SupabaseClient, brand: string): Promise<OurHours | null> {
  const { data, error } = await db.from("store_ordering").select("hours").eq("brand", brand).maybeSingle();
  if (error) throw new Error("Couldn't read the opening hours.");
  return data?.hours ?? null;
}

// What publishing would do to the store's menu. Only reads. The hours are ours once they're set, otherwise Uber's.
async function compare(db: SupabaseClient, store: Store, markup: number) {
  const [read, current, mine] = await Promise.all([readOurMenu(db), fetchMenu(db, store), ourHours(db, store.brand)]);
  const { categories, skipped, ownPrice } = read(store.brand, markup);
  const changes = changesTo(categories, current);
  const hours = mine ? uberHours(mine) : hoursOf(current);
  return { categories, skipped, ownPrice, current, changes, hours, key: await previewKey(categories, changes, hours) };
}

export async function previewMenu(db: SupabaseClient, store: Store, markup: number) {
  const { categories, skipped, ownPrice, current, changes, hours, key } = await compare(db, store, markup);
  return { key, changes, skipped, ownPrice, hours, items: itemsIn(categories).length, onUber: theirItems(current).length };
}

// Sends a whole menu, which replaces the one on Uber. That one is kept first. Returns when Uber took it.
async function putMenu(db: SupabaseClient, store: Store, menu: Json, previous: Json, items: number, by: string | null) {
  const upload = await db.from("uber_menu_uploads")
    .insert({ store_id: store.store_id, started_by: by, items, previous, sent: menu }).select("id").single();
  if (upload.error) throw new Error("Couldn't keep a copy of the menu on Uber, so nothing was changed: " + upload.error.message);
  try {
    await api(db, store.brand, "PUT", menuPath(store.store_id), menu, undefined, MENU_MS);
  } catch (e) {
    await db.from("uber_menu_uploads").update({ error: (e as Error).message }).eq("id", upload.data.id);
    if (e instanceof UberError && !e.status) throw new UberError("Uber didn't answer, so the menu may or may not have changed. Compare again to see.");
    throw e;
  }
  const at = new Date().toISOString();
  const { error } = await db.from("uber_menu_uploads").update({ done_at: at }).eq("id", upload.data.id);
  if (error) throw new Error("Uber took the menu, but that couldn't be saved here.");
  return at;
}

// Takes every item off the store's menu on Uber. Uber won't take an upload with no menu or no hours in it, so an empty one
// stays, with the same opening hours. The store needn't be linked: clearing sends no orders our way. key is the preview's, as for publishing.
export async function clearMenu(db: SupabaseClient, store: Store, markup: number, key: string, by: string) {
  const now = await compare(db, store, markup);
  const removed = theirItems(now.current).length;
  if (!removed) throw new Error("There's nothing on this store's menu to clear.");
  if (key !== now.key) throw new Error("The menu has changed since you looked. Nothing was cleared. Check it again.");
  await putMenu(db, store, uberMenu([], null, now.hours ?? everyDay("00:00", "23:59"), store.name || "Menu"), now.current, 0, by);
  const { error } = await db.from("uber_stores").update({ menu_published_at: null, menu_key: null }).eq("store_id", store.store_id);
  if (error) throw new Error("The menu is cleared, but that couldn't be saved here.");

  let left: number | null = null;
  try {
    left = theirItems(await fetchMenu(db, store)).length;
  } catch (e) {
    console.error(JSON.stringify({ uber: "couldn't read the menu back", reason: (e as Error).message }));
  }
  return { removed, left };
}

// Puts the brand's opening hours on the store's menu on Uber, changing nothing else. Uber then opens and closes the store
// by them. False when the store has no menu on Uber yet: publishing one sends the hours with it.
export async function sendHours(db: SupabaseClient, store: Store, hours: OurHours, by: string) {
  const current = await fetchMenu(db, store);
  if (!current || !Array.isArray(current.menus) || !current.menus.length) return false;
  await putMenu(db, store, withHours(current, hours), current, theirItems(current).length, by);
  return true;
}

// Replaces the store's menu on Uber with ours. key is the preview's: if either menu has changed since, nothing is sent.
// The store needn't be linked: that only decides where its orders go.
export async function publishMenu(db: SupabaseClient, store: Store, markup: number, key: string, times: { open: string; close: string }, by: string) {
  const now = await compare(db, store, markup);
  const items = itemsIn(now.categories).length;
  if (!items) throw new Error("There's nothing to publish: no item on our menu can be ordered online.");
  if (key !== now.key) throw new Error("The menu has changed since you looked. Nothing was published. Check the changes again.");
  const menu = uberMenu(now.categories, now.current, now.hours ?? everyDay(times.open, times.close), store.name || "Menu");

  const at = await putMenu(db, store, menu, now.current, items, by);
  const saved = await db.from("uber_stores")
    .update({ menu_markup: markup, menu_published_at: at, menu_key: await menuKey(now.categories) }).eq("store_id", store.store_id);
  if (saved.error) throw new Error("The menu is published, but that couldn't be saved here.");

  // Read it back: Uber answers an upload with nothing, so this is the only way to know it took every item.
  let different: number | null = null;
  try {
    const after = changesTo(now.categories, await fetchMenu(db, store));
    different = after.added.length + after.removed.length + after.changed.length;
  } catch (e) {
    console.error(JSON.stringify({ uber: "couldn't read the menu back", reason: (e as Error).message }));
  }
  return { items, different };
}

// ---------- Orders ----------
const orderPath = (id: string) => `/v1/delivery/order/${encodeURIComponent(id)}`;

export async function fetchOrder(db: SupabaseClient, brand: string, id: string): Promise<Json> {
  const json = await api(db, brand, "GET", orderPath(id) + "?expand=carts,payment");
  if (!json?.order?.id) throw new UberError("Uber's reply had no order in it.");
  return json.order;
}

export const tellAccepted = (db: SupabaseClient, brand: string, id: string, ourNumber: number) =>
  api(db, brand, "POST", orderPath(id) + "/accept", { external_reference_id: String(ourNumber), accepted_by: "Kitchen" });
export const tellReady = (db: SupabaseClient, brand: string, id: string) => api(db, brand, "POST", orderPath(id) + "/ready", {});
// An order nobody has accepted yet is denied; after that it's cancelled.
export function tellCancelled(db: SupabaseClient, brand: string, id: string, offered: boolean, reason: string) {
  const why = DECLINE_REASONS[reason];
  return offered
    ? api(db, brand, "POST", orderPath(id) + "/deny", { deny_reason: why })
    : api(db, brand, "POST", orderPath(id) + "/cancel", { cancellation_reason: why });
}

const KITCHEN = ["received", "preparing", "ready"];

// Uber cancelled it, or the customer did. The kitchen screen says so.
// Uber asked for the menu again (store.menu_refresh_request). Our menu as it is now goes to the store, with the markup it
// was last published with. Only a store whose menu was published from here: another store's menu isn't ours to replace.
// Returns what happened, for the log.
export async function refreshMenu(db: SupabaseClient, storeId: string | null): Promise<string> {
  const { data: store, error } = await db.from("uber_stores").select("store_id, name, brand, linked_at, menu_markup, menu_published_at")
    .eq("store_id", storeId ?? "").maybeSingle();
  if (error) throw new Error("Couldn't read the store: " + error.message);
  if (!store) return "not a store of ours";
  if (!store.menu_published_at) return "no menu published from here";
  const now = await compare(db, store, Number(store.menu_markup));
  const items = itemsIn(now.categories).length;
  if (!items) return "nothing on our menu to send";
  if (!now.hours) return "no opening hours to send";
  const at = await putMenu(db, store, uberMenu(now.categories, now.current, now.hours, store.name || "Menu"), now.current, items, null);
  const saved = await db.from("uber_stores").update({ menu_published_at: at, menu_key: await menuKey(now.categories) }).eq("store_id", store.store_id);
  if (saved.error) throw new Error("The menu was sent, but that couldn't be saved here.");
  return `menu sent: ${items} items`;
}

// ---------- One item at a time ----------
const itemPath = (storeId: string, itemId: string) => `${menuPath(storeId)}/items/${encodeURIComponent(itemId)}`;

// The store's items on Uber, with our price for each at the markup the menu was published with.
export async function storeItems(db: SupabaseClient, store: Store, markup: number) {
  const [read, current] = await Promise.all([readOurMenu(db), fetchMenu(db, store)]);
  return itemsOnUber(read(store.brand, markup).categories, current);
}

async function oneItem(db: SupabaseClient, store: Store, markup: number, itemId: string) {
  const item = (await storeItems(db, store, markup)).find((i) => i.id === itemId);
  if (!item) throw new Error("That item isn't on this store's menu on Uber Eats any more. Look again.");
  return item;
}

// Changes one item's price on Uber to ours, without sending the whole menu.
export async function sendItemPrice(db: SupabaseClient, store: Store, markup: number, itemId: string) {
  const item = await oneItem(db, store, markup, itemId);
  if (item.ours === null) throw new Error("This item wasn't published from here, so there's no price of ours to send. Publish our menu instead.");
  await api(db, store.brand, "POST", itemPath(store.store_id, itemId), priceChange(item.ours));
  return await storeItems(db, store, markup);
}

// Marks one item sold out on Uber until tomorrow, or puts it back on sale.
export async function sendItemStock(db: SupabaseClient, store: Store, markup: number, itemId: string, isSoldOut: boolean) {
  await oneItem(db, store, markup, itemId);
  await api(db, store.brand, "POST", itemPath(store.store_id, itemId), stockChange(isSoldOut));
  return await storeItems(db, store, markup);
}

export async function cancelledByUber(db: SupabaseClient, platformOrderId: string) {
  const { data, error } = await db.from("orders")
    .update({ status: "cancelled", cancelled_at: new Date().toISOString(), cancel_reason: "platform" })
    .eq("platform_order_id", platformOrderId).in("status", KITCHEN).select("id").maybeSingle();
  if (error) throw new Error("Couldn't cancel the order: " + error.message);
  return !!data;
}

// Saves Uber's order, or brings ours up to date with it. Safe to run twice for the same order. changed: the customer
// edited the order, so its items are read again. from: the brand whose connection it came through. Returns what happened,
// for the log.
export async function saveUberOrder(db: SupabaseClient, from: string, uber: Json, changed = false): Promise<string> {
  const state = stateOf(uber);
  const id = String(uber.id);
  const find = async () => {
    const { data, error } = await db.from("orders").select("id, platform_state").eq("platform_order_id", id).maybeSingle();
    if (error) throw new Error("Couldn't read our copy of the order: " + error.message);
    return data;
  };
  const ours = await find();
  if (state === "failed") return ours && await cancelledByUber(db, id) ? "cancelled" : "already over";
  if (ours && !changed) return await followState(db, ours, state);
  if (!ours && state === "over") return "already over";

  const codes = itemCodes(uber);
  const storeId = String(uber?.store?.id ?? "");
  const [stores, catalogue, conn] = await Promise.all([
    db.from("uber_stores").select("brand").eq("store_id", storeId).maybeSingle(),
    // SKUs are in capitals, like the Xero codes they are. Both brands hold the same rows, so either will do.
    db.from("yoco_catalogue").select("yoco_id, sku").eq("kind", "variant").in("sku", codes),
    uberConnection(db, from),
  ]);
  if (stores.error || catalogue.error) throw new Error("Couldn't match the order's items.");
  const brand: string = stores.data?.brand ?? from;
  const read = readOrder(uber, brand, catalogue.data);

  if (ours) {
    await replaceLines(db, ours.id, read.lines);
    const { error } = await db.from("orders").update({
      total: read.total, kitchen_note: read.note, brand, brands: [brand], due_at: read.dueAt, platform_changed_at: new Date().toISOString(),
    }).eq("id", ours.id);
    if (error) throw new Error("Couldn't update the order: " + error.message);
    return "changed";
  }

  const fields = {
    platform_order_id: id,
    platform_state: state,
    platform_accept_by: read.acceptBy,
    due_at: read.dueAt,
    customer_name: read.customerName,
    kitchen_note: read.note,
    total: read.total,
    brand,
    brands: [brand],
  };
  const insert = (ref: string) => db.from("orders").insert({
    ...fields,
    channel: "uber_eats",
    platform_ref: ref,
    status: "received",
    paid_at: read.createdAt,
    access_token: Array.from(crypto.getRandomValues(new Uint8Array(32))).map((b) => b.toString(16).padStart(2, "0")).join(""),
    collection_code: "0000", // not used: Uber's courier collects
    customer_email: null,
    payment_mode: conn.environment === "production" ? "live" : "test",
  }).select("id").single();

  let saved = await insert(read.ref);
  if (saved.error?.code === "23505") {
    // Uber sent it twice at the same moment, and the other one got there first.
    if (await find()) return "already saved";
    // Or the kitchen typed it in from Uber's tablet before it arrived: that order becomes this one, with Uber's items.
    const typed = await db.from("orders").update(fields).eq("channel", "uber_eats").eq("brand", brand).ilike("platform_ref", read.ref)
      .is("platform_order_id", null).in("status", KITCHEN).select("id").maybeSingle();
    if (typed.error) throw new Error("Couldn't join the order to the one typed in: " + typed.error.message);
    if (typed.data) {
      await replaceLines(db, typed.data.id, read.lines);
      return "joined to the one typed in";
    }
    // Or two different orders in the kitchen share a five-character number.
    saved = await insert(`${read.ref}-${id.slice(0, 4).toUpperCase()}`);
  }
  if (saved.error) throw new Error("Couldn't save the order: " + saved.error.message);
  const lines = await db.from("order_lines").insert(read.lines.map((l) => ({ ...l, order_id: saved.data!.id })));
  if (lines.error) {
    await db.from("orders").delete().eq("id", saved.data!.id);
    throw new Error("Couldn't save the order's items: " + lines.error.message);
  }
  return "saved";
}

// Accepted somewhere else, on Uber's own tablet say.
async function followState(db: SupabaseClient, ours: { id: string; platform_state: string }, state: string) {
  if (ours.platform_state !== "offered" || state === "offered") return "no change";
  const { error } = await db.from("orders").update({ platform_state: "accepted", platform_error: null }).eq("id", ours.id).eq("platform_state", "offered");
  if (error) throw new Error("Couldn't update the order: " + error.message);
  return "accepted";
}

// The new lines go in before the old ones come out, so the kitchen never sees an order with nothing in it.
async function replaceLines(db: SupabaseClient, orderId: string, lines: object[]) {
  const old = await db.from("order_lines").select("id").eq("order_id", orderId);
  if (old.error) throw new Error("Couldn't read the order's items: " + old.error.message);
  const added = await db.from("order_lines").insert(lines.map((l) => ({ ...l, order_id: orderId })));
  if (added.error) throw new Error("Couldn't save the order's items: " + added.error.message);
  const gone = await db.from("order_lines").delete().in("id", old.data.map((l) => l.id));
  if (gone.error) throw new Error("Couldn't remove the order's old items: " + gone.error.message);
}

// ---------- The Products tab's copy of what's on Uber Eats ----------
// Reads every store's menu. Returns what went wrong, in words: one store failing leaves the copy of it as it was.
export async function refreshUberItems(db: SupabaseClient): Promise<string[]> {
  const { data: stores, error } = await db.from("uber_stores").select("store_id, name, brand, linked_at");
  if (error) return ["Couldn't read the list of Uber Eats stores."];
  const problems = await Promise.all((stores as Store[]).map(async (store) => {
    try {
      const at = new Date().toISOString();
      const rows = theirItems(await fetchMenu(db, store)).map((i) => ({
        channel: "uber_eats", brand: store.brand, store_id: store.store_id, item_id: i.id, code: i.sku || null, name: i.name || "Unnamed", price: i.cents / 100, synced_at: at,
      }));
      // sku isn't in the rows, so the links made by hand stay.
      const saved = rows.length ? await db.from("channel_items").upsert(rows, { onConflict: "channel,store_id,item_id" }) : null;
      if (saved?.error) throw new Error("couldn't save its menu");
      const gone = await db.from("channel_items").delete().eq("channel", "uber_eats").eq("store_id", store.store_id).lt("synced_at", at);
      if (gone.error) throw new Error("couldn't tidy up its menu");
      return null;
    } catch (e) {
      return `Uber Eats, ${store.name || store.store_id}: ${(e as Error).message}`;
    }
  }));
  // Stores that aren't ours to see any more.
  let old = db.from("channel_items").delete().eq("channel", "uber_eats");
  if (stores.length) old = old.not("store_id", "in", `(${stores.map((s) => `"${s.store_id}"`).join(",")})`);
  const dropped = await old;
  if (dropped.error) problems.push("Couldn't tidy up the items of old Uber Eats stores.");
  return problems.filter((p) => p !== null);
}
