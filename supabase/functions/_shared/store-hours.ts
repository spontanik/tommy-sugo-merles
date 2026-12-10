// Pure logic for a brand's weekly opening hours: checking what the admin sends, and the shape Uber Eats wants them in.
// Whether a brand is open at a given moment is worked out in the database (public.ordering_status), so the website,
// the kitchen screen and the checkout all agree.

// deno-lint-ignore no-explicit-any
type Json = any;

export const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
// {"monday": ["11:00", "21:00"], ...}. A day that isn't there is closed.
export type Hours = Record<string, [string, string]>;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

export class HoursError extends Error {}

// The hours as the admin sent them, checked. Uber Eats needs at least an hour on a day, closing on the same day.
export function cleanHours(input: Json): Hours {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HoursError("Add the opening hours.");
  const out: Hours = {};
  for (const day of DAYS) {
    const v = input[day];
    if (v == null || v === false) continue;
    const name = day[0].toUpperCase() + day.slice(1);
    if (!Array.isArray(v) || v.length !== 2 || !TIME.test(String(v[0])) || !TIME.test(String(v[1]))) {
      throw new HoursError(`Add ${name}'s opening and closing times, or mark it closed.`);
    }
    const [open, close] = [String(v[0]), String(v[1])];
    if (minutes(close) - minutes(open) < 60) throw new HoursError(`On ${name}, close at least an hour after opening, on the same day.`);
    out[day] = [open, close];
  }
  if (!Object.keys(out).length) throw new HoursError("Open on at least one day. To stop orders for a while, switch the store off instead.");
  return out;
}

// The hours as a menu's service_availability on Uber Eats.
export function uberHours(hours: Hours) {
  return DAYS.filter((d) => hours[d]).map((day_of_week) => ({
    day_of_week,
    time_periods: [{ start_time: hours[day_of_week][0], end_time: hours[day_of_week][1] }],
  }));
}

// A menu read from Uber, with these hours on every menu in it, ready to send back. Nothing else changes.
// Uber's reference for reading a menu spells the field without the second i; the upload uses the right spelling.
export function withHours(menu: Json, hours: Hours): Json {
  const availability = uberHours(hours);
  return {
    ...menu,
    menus: (Array.isArray(menu?.menus) ? menu.menus : []).map((m: Json) => {
      const { service_availablity: _old, ...rest } = m ?? {};
      return { ...rest, service_availability: availability };
    }),
  };
}

// When a closed brand opens again, for a customer: "today at 11:00", "tomorrow at 11:00", "on Friday at 11:00", or a
// date when it's more than a week off. In South African time.
const SAST_MS = 2 * 3600000;
const DAY_MS = 86400000;
export function whenOpens(iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  const day = (t: number) => Math.floor((t + SAST_MS) / DAY_MS);
  const local = new Date(at + SAST_MS);
  const time = String(local.getUTCHours()).padStart(2, "0") + ":" + String(local.getUTCMinutes()).padStart(2, "0");
  const ahead = day(at) - day(now);
  if (ahead <= 0) return `today at ${time}`;
  if (ahead === 1) return `tomorrow at ${time}`;
  const weekday = DAYS[(local.getUTCDay() + 6) % 7];
  const name = weekday[0].toUpperCase() + weekday.slice(1);
  if (ahead < 7) return `on ${name} at ${time}`;
  const month = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][local.getUTCMonth()];
  return `on ${name} ${local.getUTCDate()} ${month} at ${time}`;
}

// What the checkout says when one of the order's brands isn't taking orders. Null when they all are.
export function closedMessage(rows: { brand: string; open: boolean; opens_at: string | null }[], brands: string[], names: Record<string, string>, now = Date.now()) {
  const shut = rows.filter((r) => brands.includes(r.brand) && !r.open);
  if (!shut.length) return null;
  return shut.map((r) => `${names[r.brand] ?? r.brand} isn't taking online orders right now.` +
    (r.opens_at ? ` We open again ${whenOpens(r.opens_at, now)}.` : "")).join(" ");
}

// The Shop has its own switch, the same on every row of ordering_status (shop_open). What the checkout says for an order
// holding something from the Shop while it's off; null while it's on. A row without shop_open counts as off.
export function shopClosedMessage(rows: { shop_open?: boolean | null }[]) {
  return rows.length && rows.every((r) => r.shop_open === true) ? null : "The Shop isn't taking orders yet.";
}
