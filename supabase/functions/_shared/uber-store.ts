// Pure logic for a store on Uber Eats: whether it's taking orders, pausing it, how long its food takes, and which app
// handles its orders. No Deno or network dependencies so it can be tested on its own.
// Uber's shapes: developer.uber.com/docs/eats/references/api/store_suite and integration_activation_suite.

// deno-lint-ignore no-explicit-any
type Json = any;

// How long the kitchen can pause a store for. A pause always ends by itself, so a forgotten one can't lose days of orders.
const PAUSE_MINUTES: Record<string, number> = { "30": 30, "60": 60, "120": 120 };
const SAST_MS = 2 * 3600000; // South Africa is two hours ahead all year
const DAY_MS = 86400000;

// When a pause starting now ends, the way Uber wants it. today: midnight here. Null when the choice isn't one of ours.
export function pauseUntil(choice: string, now = Date.now()): string | null {
  const end = choice === "today" ? (Math.floor((now + SAST_MS) / DAY_MS) + 1) * DAY_MS - SAST_MS
    : Object.hasOwn(PAUSE_MINUTES, choice) ? now + PAUSE_MINUTES[choice] * 60000 : null;
  return end === null ? null : new Date(end).toISOString().replace(/\.\d+Z$/, "Z");
}

// Uber's limit is three hours.
export const MAX_PREP_MINUTES = 180;
export function prepSeconds(minutes: unknown): number | null {
  const n = Number(minutes);
  return Number.isInteger(n) && n >= 1 && n <= MAX_PREP_MINUTES ? n * 60 : null;
}

// Why a store isn't taking orders. canOpen: whether asking Uber to open it could help.
const WHY: Record<string, { why: string; canOpen: boolean }> = {
  OUT_OF_MENU_HOURS: { why: "Outside its opening hours", canOpen: false },
  INVISIBLE: { why: "Hidden by Uber Eats", canOpen: false },
  PAUSED_BY_UBER: { why: "Paused by Uber Eats", canOpen: true },
  PAUSED_BY_RESTAURANT: { why: "Paused by the restaurant", canOpen: true },
};

export type StoreStatus = { open: boolean; why: string | null; canOpen: boolean; until: string | null };

export function readStatus(json: Json): StoreStatus | null {
  const status = String(json?.status ?? "").toUpperCase();
  if (!status) return null;
  if (status === "ONLINE") return { open: true, why: null, canOpen: false, until: null };
  const reason = String(json?.offline_reason ?? "").toUpperCase();
  const known = Object.hasOwn(WHY, reason) ? WHY[reason] : { why: "Not taking orders", canOpen: true };
  const until = Date.parse(String(json?.is_offline_until ?? ""));
  // Uber says 31 December 2099 when there's no end.
  return { open: false, ...known, until: until < Date.UTC(2099, 0) ? new Date(until).toISOString() : null };
}

// The store's usual preparation time in minutes. Null when Uber doesn't say.
export function readPrepMinutes(store: Json): number | null {
  const seconds = Number(store?.prep_times?.default_value ?? NaN);
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds / 60) : null;
}

// Who handles the store's orders, from Uber's record of our app's connection to it.
export type StoreConnection = { sendsOrders: boolean; manager: "us" | "other" | "none"; pending: boolean };

export function readConnection(json: Json, clientId: string | null): StoreConnection {
  const manager = String(json?.order_manager_client_id ?? "");
  return {
    sendsOrders: (json?.integration_enabled ?? json?.pos_integration_enabled) === true,
    manager: manager ? (manager === clientId ? "us" : "other") : json?.is_order_manager === true ? "us" : "none",
    pending: json?.is_order_manager_pending === true,
  };
}
