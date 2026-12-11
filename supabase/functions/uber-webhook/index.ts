// Receives Uber Eats' notifications. Public by necessity (deploy with verify_jwt off). Uber signs each one with the app's
// client secret, so nothing is believed without that signature. The notification only says which order to look at: the
// order itself is always fetched from Uber. Both brands' apps use this one address: the signature tells them apart, or the
// store when both have the same app.
// Uber sends a notification again when the answer is a 5xx, up to seven times in all.
import { adminClient, BRANDS, getSecret } from "../_shared/yoco.ts";
import { readEvent, signatureMatches, type UberEvent } from "../_shared/uber-order.ts";
import { cancelledByUber, fetchOrder, refreshMenu, saveUberOrder, UberError } from "../_shared/uber.ts";

// Supabase keeps the function going for work handed to this after the answer has been sent.
declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void } | undefined;

const MAX_BODY = 100_000;
const ok = () => new Response(null, { status: 200 });

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Use POST.", { status: 405 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return new Response("Too large.", { status: 413 });
  const db = adminClient();

  let secrets: (string | null)[];
  try {
    secrets = await Promise.all(BRANDS.map((b) => getSecret(db, b, "uber_client_secret")));
  } catch {
    return new Response("Try again.", { status: 503 });
  }
  const signature = req.headers.get("X-Uber-Signature");
  const matches = await Promise.all(secrets.map(async (s) => !!s && await signatureMatches(s, raw, signature)));
  const signedBy = BRANDS.filter((_, i) => matches[i]);
  if (!signedBy.length) {
    console.warn(JSON.stringify({ uber: "webhook refused", reason: secrets.some(Boolean) ? "wrong signature" : "no client secret saved" }));
    return new Response("Unauthorised.", { status: 401 });
  }

  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { body = null; }
  const event = readEvent(body);
  if (!event) {
    console.warn(JSON.stringify({ uber: "webhook ignored", reason: "not an event we can read" }));
    return ok();
  }
  const log = (outcome: string, extra: object = {}) =>
    console.log(JSON.stringify({ uber: event.type, event: event.id, order: event.orderIds[0], outcome, ...extra }));

  try {
    const store = event.storeId ? await db.from("uber_stores").select("brand").eq("store_id", event.storeId).maybeSingle() : null;
    if (store?.error) throw new Error("Couldn't read the store: " + store.error.message);
    const brand = signedBy.find((b) => b === store?.data?.brand) ?? signedBy[0];
    const seen = await db.from("uber_events").upsert(
      { event_id: event.id, brand, event_type: event.type, store_id: event.storeId, order_id: event.orderIds[0] ?? null },
      { onConflict: "event_id", ignoreDuplicates: true },
    );
    if (seen.error) throw new Error("Couldn't note the event: " + seen.error.message);
    const { data: noted, error } = await db.from("uber_events").select("handled_at").eq("event_id", event.id).single();
    if (error) throw new Error("Couldn't read the event: " + error.message);
    if (noted.handled_at) {
      log("already handled");
      return ok();
    }
    if (event.type === "store.menu_refresh_request") {
      // Uber wants our menu again. Sending a whole menu takes longer than Uber waits for an answer, so it's answered
      // first. It counts as handled from now, so a second copy of the request doesn't send the menu twice.
      const started = new Date().toISOString();
      await Promise.all([
        db.from("uber_events").update({ outcome: "sending the menu", handled_at: started }).eq("event_id", event.id),
        db.from("uber_connection").update({ last_event_at: started }).eq("brand", brand),
      ]);
      const work = refreshMenu(db, event.storeId)
        .then(async (outcome) => {
          await db.from("uber_events").update({ outcome }).eq("event_id", event.id);
          log(outcome);
        })
        .catch(async (e) => {
          // Not handled after all, so it shows in Settings.
          const reason = (e as Error).message;
          await db.from("uber_events").update({ outcome: "failed: " + reason.slice(0, 300), handled_at: null }).eq("event_id", event.id);
          log("failed", { reason });
        });
      if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work); else await work;
      return ok();
    }
    const outcome = await handle(db, brand, event);
    const now = new Date().toISOString();
    await Promise.all([
      db.from("uber_events").update({ outcome, handled_at: now }).eq("event_id", event.id),
      db.from("uber_connection").update({ last_event_at: now }).eq("brand", brand),
    ]);
    log(outcome);
    return ok();
  } catch (e) {
    const reason = (e as Error).message;
    await db.from("uber_events").update({ outcome: "failed: " + reason.slice(0, 300) }).eq("event_id", event.id);
    log("failed", { reason });
    return new Response("Processing failed.", { status: 500 });
  }
});

async function handle(db: ReturnType<typeof adminClient>, brand: string, event: UberEvent): Promise<string> {
  switch (event.type) {
    case "orders.notification":
    case "orders.scheduled.notification":
    case "orders.release":
      return await saveUberOrder(db, brand, await fetchFirst(db, brand, event.orderIds));
    case "orders.customer_order_edit":
    case "orders.fulfillment_issues.resolved":
    case "order.fulfillment_issues.resolved":
      return await saveUberOrder(db, brand, await fetchFirst(db, brand, event.orderIds), true);
    case "orders.failure":
    case "orders.cancel": {
      for (const id of event.orderIds) if (await cancelledByUber(db, id)) return "cancelled";
      return "not in the kitchen";
    }
    case "store.deprovisioned": {
      // Our app was taken off a store, here or in Uber Eats Manager. Its orders won't come any more, so don't say they do.
      const ids = [event.storeId, ...event.orderIds].filter((id): id is string => !!id);
      const { data, error } = await db.from("uber_stores").update({ linked_at: null }).eq("brand", brand).in("store_id", ids)
        .not("linked_at", "is", null).select("store_id");
      if (error) throw new Error("Couldn't unlink the store: " + error.message);
      return data.length ? "store unlinked" : "noted";
    }
    default:
      return "noted";
  }
}

async function fetchFirst(db: ReturnType<typeof adminClient>, brand: string, ids: string[]) {
  let last: Error = new Error("The event didn't say which order.");
  for (const id of ids) {
    try {
      return await fetchOrder(db, brand, id);
    } catch (e) {
      last = e as Error;
      if (!(e instanceof UberError) || (e.status !== 404 && e.status !== 400)) throw e;
    }
  }
  throw last;
}
