// Caps how often the public endpoints can be called: per caller, and overall as a backstop (the caller's address comes
// from request headers, which a determined sender can vary). Counts rows in request_hits. If the count itself fails,
// the request is let through: a broken limiter mustn't stop customers ordering.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.95.0";

export type Limit = { who: string; max: number };

// The caller's address as the platform reports it. "unknown" still gets a limit of its own.
export function callerAddress(headers: Headers) {
  const direct = headers.get("cf-connecting-ip")?.trim();
  if (direct) return direct;
  return headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}

export async function hashed(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value.toLowerCase()));
  return Array.from(new Uint8Array(digest).slice(0, 16)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// True when every limit still has room in the last `minutes`; then this request is counted against each of them.
export async function withinLimits(db: SupabaseClient, kind: string, minutes: number, limits: Limit[]) {
  try {
    const since = new Date(Date.now() - minutes * 60_000).toISOString();
    const counts = await Promise.all(limits.map((l) =>
      db.from("request_hits").select("id", { count: "exact", head: true }).eq("kind", kind).eq("who", l.who).gte("at", since)
    ));
    const failed = counts.find((c) => c.error);
    if (failed) throw new Error(failed.error!.message);
    const over = limits.find((l, i) => (counts[i].count ?? 0) >= l.max);
    if (over) {
      console.warn(JSON.stringify({ limit: kind, outcome: "refused", who: over.who === "all" ? "all" : "caller" }));
      return false;
    }
    const { error } = await db.from("request_hits").insert(limits.map((l) => ({ kind, who: l.who })));
    if (error) throw new Error(error.message);
    return true;
  } catch (e) {
    console.error(JSON.stringify({ limit: kind, outcome: "not checked", reason: (e as Error).message }));
    return true;
  }
}
