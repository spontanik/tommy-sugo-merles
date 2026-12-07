// Called by the kitchen display (admin.spontanik.co.za/kitchen) and by the kitchen logins card in /admin Settings.
// Kitchen logins and admins can use the screen; only admins can add or remove kitchen logins.
// Deploy with verify_jwt off: the session is checked below.
import { adminClient } from "../_shared/yoco.ts";
import { CORS, reply } from "../_shared/orders.ts";
import { BACK, cleanRef, cleanText, FORWARD, KitchenError, PLATFORMS, priceQuickAdd } from "../_shared/kitchen.ts";
import { DECLINE_REASONS, stateOf } from "../_shared/uber-order.ts";
import {
  fetchOrder, openStore, pauseOrders, prepMinutes, saveUberOrder, setPrepTime, storeStatus, tellAccepted, tellCancelled, tellReady, UberError,
} from "../_shared/uber.ts";
import { MAX_PREP_MINUTES, pauseUntil, prepSeconds } from "../_shared/uber-store.ts";

const BRANDS = ["tommy", "merles"];
// Invites land on the admin page, which can set a password. It sends kitchen logins on to the kitchen screen.
const INVITE_TO = "https://admin.spontanik.co.za/";

function randomHex(bytes: number) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes))).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply({ ok: false, error: "Use POST." }, 405);

  const db = adminClient();
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth, error: authError } = token ? await db.auth.getUser(token) : { data: null, error: true };
  if (authError || !auth?.user) return reply({ ok: false, error: "Please sign in again." }, 401);
  const userId = auth.user.id;
  const [{ data: admin }, { data: staff }] = await Promise.all([
    db.from("admins").select("user_id").eq("user_id", userId).maybeSingle(),
    db.from("kitchen_staff").select("user_id").eq("user_id", userId).maybeSingle(),
  ]);
  if (!admin && !staff) return reply({ ok: false, error: "This login can't use the kitchen screen." }, 403);

  const body = await req.json().catch(() => ({}));
  const action = String(body.action ?? "");

  try {
    switch (action) {
      case "add_order": return await addOrder(db, userId, body);
      case "set_status": case "back": case "collect": case "cancel": case "accept": case "tell_ready": return await changeOrder(db, action, body);
      case "uber_stores": return await uberStores(db);
      case "uber_pause": case "uber_open": case "uber_prep": return await changeUberStore(db, userId, action, body);
      case "invite_staff": case "remove_staff":
        if (!admin) return reply({ ok: false, error: "Only an admin can change kitchen logins." }, 403);
        return action === "invite_staff" ? await inviteStaff(db, userId, body) : await removeStaff(db, body);
      default:
        return reply({ ok: false, error: "Unknown action." }, 400);
    }
  } catch (e) {
    if (e instanceof KitchenError) return reply({ ok: false, error: e.message });
    console.error(JSON.stringify({ action, outcome: "failed", reason: (e as Error).message }));
    return reply({ ok: false, error: "Something went wrong. Try again in a moment." }, 500);
  }
});

// deno-lint-ignore no-explicit-any
type Db = any;

// A Mr D or Uber Eats order, typed in from the platform's tablet. It's paid on the platform, so it goes straight to
// the kitchen as received. A test order is marked so it stays out of the reports.
async function addOrder(db: Db, userId: string, body: Record<string, unknown>) {
  const channel = String(body.channel);
  if (!PLATFORMS.includes(channel as never)) throw new KitchenError("Choose Mr D or Uber Eats.");
  const brand = String(body.brand);
  if (!BRANDS.includes(brand)) throw new KitchenError("Choose Tommy Sugo or Merle's.");
  const ref = cleanRef(body.platformRef);
  const lines = Array.isArray(body.lines) ? body.lines : [];

  const ids = [...new Set(lines.map((l) => String(l?.variantId)))];
  const { data: rows, error } = await db.from("yoco_catalogue")
    .select("yoco_id, kind, sku, name, option_label, price, is_available, modifier_groups")
    .eq("brand", brand).in("yoco_id", ids.slice(0, 50));
  if (error) throw new Error("Couldn't read the Yoco catalogue: " + error.message);
  const { lines: priced, totalCents } = priceQuickAdd(lines, rows, brand);

  const now = new Date().toISOString();
  const { data: order, error: saveError } = await db.from("orders").insert({
    brand,
    brands: [brand],
    channel,
    platform_ref: ref,
    status: "received",
    paid_at: now,
    access_token: randomHex(32),
    collection_code: "0000", // not used: the platform's driver collects
    customer_name: cleanText(body.customerName, 80) ?? "",
    customer_email: null,
    kitchen_note: cleanText(body.note, 300),
    total: totalCents / 100,
    payment_mode: body.test === true ? "test" : "live",
    added_by: userId,
  }).select("id, number").single();
  if (saveError) {
    if (saveError.code === "23505") throw new KitchenError(`That ${channel === "mr_d" ? "Mr D" : "Uber Eats"} order is already on the screen.`);
    throw new Error("Couldn't save the order: " + saveError.message);
  }
  const saved = await db.from("order_lines").insert(priced.map((l) => ({ ...l, order_id: order.id })));
  if (saved.error) {
    await db.from("orders").delete().eq("id", order.id);
    throw new Error("Couldn't save the order's items: " + saved.error.message);
  }
  console.log(JSON.stringify({ action: "add_order", order: order.id, channel, lines: priced.length }));
  return reply({ ok: true, id: order.id, number: order.number });
}

async function changeOrder(db: Db, action: string, body: Record<string, unknown>) {
  const { data: order, error } = await db.from("orders").select("id, number, brand, status, channel, collection_code, platform_order_id, platform_state")
    .eq("id", String(body.id)).maybeSingle();
  if (error || !order) throw new KitchenError("We can't find that order.");
  // An order that came from Uber itself, not one typed in: Uber has to hear what the kitchen does with it.
  const uberId = order.platform_order_id as string | null;

  // Only moves on if the order is still where the screen thought it was, in case two screens are open.
  const move = async (from: string[], changes: object) => {
    const { data, error } = await db.from("orders").update(changes).eq("id", order.id).in("status", from).select("id").maybeSingle();
    if (error) throw new Error("Couldn't update the order: " + error.message);
    return reply(data ? { ok: true } : { ok: false, error: "Someone else has just updated this order." });
  };

  switch (action) {
    case "accept": {
      if (!uberId) throw new KitchenError("This order doesn't need accepting.");
      if (!["received", "preparing", "ready"].includes(order.status)) throw new KitchenError("This order isn't in the kitchen any more.");
      if (order.platform_state !== "offered") return reply({ ok: true });
      await askUber(db, order.brand, uberId, () => tellAccepted(db, order.brand, uberId, order.number), true);
      const { error } = await db.from("orders").update({ platform_state: "accepted", platform_error: null }).eq("id", order.id).eq("platform_state", "offered");
      if (error) throw new Error("Couldn't save that the order is accepted: " + error.message);
      return reply({ ok: true });
    }
    case "set_status": {
      const step = FORWARD[String(body.status)];
      if (!step) throw new KitchenError("That isn't a step this order can move to.");
      if (uberId && order.platform_state === "offered") throw new KitchenError("Accept this order first.");
      const moved = await move([step.from], { status: body.status, [step.at]: new Date().toISOString() });
      // The food is ready whether or not Uber can be reached, so the order moves on first.
      if (uberId && body.status === "ready" && (await moved.clone().json()).ok) await sendReady(db, order.brand, order.id, uberId);
      return moved;
    }
    case "tell_ready": {
      if (!uberId || order.status !== "ready") throw new KitchenError("This order isn't waiting for Uber.");
      if (order.platform_state !== "ready" && !(await sendReady(db, order.brand, order.id, uberId))) {
        throw new KitchenError("Uber still can't be told. Mark it ready on the Uber Eats tablet.");
      }
      return reply({ ok: true });
    }
    case "back": {
      const step = BACK[order.status];
      if (!step) throw new KitchenError("This order can't go back a step.");
      if (order.platform_state === "ready") throw new KitchenError("Uber already knows this order is ready.");
      return await move([order.status], { status: step.to, [step.clear]: null });
    }
    case "collect": {
      // A website customer shows their code. A platform's driver has the platform's order number instead.
      if (order.channel === "website" && String(body.code ?? "").trim() !== order.collection_code) {
        throw new KitchenError("That code doesn't match this order.");
      }
      return await move(["ready"], { status: "collected", collected_at: new Date().toISOString() });
    }
    case "cancel": {
      // Website orders are cancelled in /admin, where the refund is explained. Here: a platform order typed in by mistake,
      // or cancelled on the platform.
      if (order.channel === "website") throw new KitchenError("Cancel website orders on the admin Orders tab.");
      if (!["received", "preparing", "ready"].includes(order.status)) throw new KitchenError("This order isn't in the kitchen any more.");
      if (uberId) {
        const reason = String(body.reason ?? "");
        if (!Object.hasOwn(DECLINE_REASONS, reason)) throw new KitchenError("Choose why the order can't be made.");
        await askUber(db, order.brand, uberId, () => tellCancelled(db, order.brand, uberId, order.platform_state === "offered", reason));
        // Uber's own notice of this can get here first and cancel it as Uber's doing. It was ours.
        return await move(["received", "preparing", "ready", "cancelled"], { status: "cancelled", cancelled_at: new Date().toISOString(), cancel_reason: "staff" });
      }
      return await move(["received", "preparing", "ready"], { status: "cancelled", cancelled_at: new Date().toISOString(), cancel_reason: "staff" });
    }
  }
  throw new KitchenError("Unknown action.");
}

// Tells Uber something that only counts once Uber agrees. If Uber refuses, the order may have moved on there already
// (accepted on Uber's tablet, cancelled by the customer, timed out), so Uber is asked where it is and ours follows.
async function askUber(db: Db, brand: string, uberId: string, tell: () => Promise<unknown>, accepting = false) {
  try {
    await tell();
  } catch (e) {
    if (!(e instanceof UberError)) throw e;
    let now = "";
    try {
      const uber = await fetchOrder(db, brand, uberId);
      await saveUberOrder(db, brand, uber);
      now = stateOf(uber);
    } catch { /* Uber can't be reached at all: the first error says so. */ }
    if (accepting && now === "accepted") return;
    if (now === "failed") throw new KitchenError("This order was already cancelled on Uber Eats.");
    throw new KitchenError(`${e.message} Try again, or use the Uber Eats tablet.`);
  }
}

// Tells Uber's courier the food is ready. If that fails the order says so on the screen, with a button to try again.
async function sendReady(db: Db, brand: string, orderId: string, uberId: string) {
  let problem: string | null = null;
  try {
    await tellReady(db, brand, uberId);
  } catch (e) {
    problem = (e as Error).message;
  }
  const { error } = await db.from("orders").update(problem ? { platform_error: problem } : { platform_state: "ready", platform_error: null }).eq("id", orderId);
  if (error) console.error(JSON.stringify({ uber: "couldn't save what Uber said", order: orderId, reason: error.message }));
  return !problem;
}

// The Uber Eats stores whose orders come to this screen, and whether each is taking orders. One that Uber can't tell us
// about still shows, with the reason.
async function uberStores(db: Db) {
  const { data, error } = await db.from("uber_stores").select("store_id, name, brand").not("linked_at", "is", null).order("name");
  if (error) throw new Error("Couldn't read the stores: " + error.message);
  const stores = await Promise.all(data.map(async (s: { store_id: string; name: string; brand: string }) => {
    const [status, prep] = await Promise.allSettled([storeStatus(db, s.brand, s.store_id), prepMinutes(db, s.brand, s.store_id)]);
    return {
      id: s.store_id,
      name: s.name,
      brand: s.brand,
      status: status.status === "fulfilled" ? status.value : null,
      prep: prep.status === "fulfilled" ? prep.value : null,
      error: status.status === "rejected" ? (status.reason as Error).message : null,
    };
  }));
  return reply({ ok: true, stores });
}

// Only stores linked to this screen: the kitchen has no business changing any other.
async function changeUberStore(db: Db, userId: string, action: string, body: Record<string, unknown>) {
  const { data: store, error } = await db.from("uber_stores").select("store_id, brand").eq("store_id", String(body.storeId ?? ""))
    .not("linked_at", "is", null).maybeSingle();
  if (error) throw new Error("Couldn't read the store: " + error.message);
  if (!store) throw new KitchenError("That store isn't linked to the kitchen screen.");
  try {
    if (action === "uber_open") {
      await openStore(db, store.brand, store.store_id);
    } else if (action === "uber_pause") {
      const until = pauseUntil(String(body.until ?? ""));
      if (!until) throw new KitchenError("Choose how long to pause for.");
      await pauseOrders(db, store.brand, store.store_id, until);
    } else {
      const seconds = prepSeconds(body.minutes);
      if (!seconds) throw new KitchenError(`A preparation time is from 1 to ${MAX_PREP_MINUTES} minutes.`);
      await setPrepTime(db, store.brand, store.store_id, seconds);
    }
  } catch (e) {
    if (e instanceof UberError) throw new KitchenError(`${e.message} Try again, or use the Uber Eats tablet.`);
    throw e;
  }
  console.log(JSON.stringify({ action, store: store.store_id, by: userId }));
  return reply({ ok: true });
}

async function inviteStaff(db: Db, adminId: string, body: Record<string, unknown>) {
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new KitchenError("Type a valid email address.");
  const { data: existing, error } = await db.rpc("kitchen_user_id", { p_email: email });
  if (error) throw new Error("Couldn't look the login up: " + error.message);
  let userId = existing as string | null;
  let invited = false;
  if (!userId) {
    const res = await db.auth.admin.inviteUserByEmail(email, { redirectTo: INVITE_TO });
    if (res.error) throw new Error("Couldn't send the invite: " + res.error.message);
    userId = res.data.user.id;
    invited = true;
  }
  const saved = await db.from("kitchen_staff").upsert({ user_id: userId, email, added_by: adminId }, { onConflict: "user_id" });
  if (saved.error) throw new Error("Couldn't save the kitchen login: " + saved.error.message);
  return reply({ ok: true, invited });
}

async function removeStaff(db: Db, body: Record<string, unknown>) {
  const { error } = await db.from("kitchen_staff").delete().eq("user_id", String(body.userId));
  if (error) throw new Error("Couldn't remove the kitchen login: " + error.message);
  return reply({ ok: true });
}
