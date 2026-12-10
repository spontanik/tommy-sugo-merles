import { test } from "node:test";
import assert from "node:assert/strict";
import { callerAddress, hashed, withinLimits } from "./rate-limit.ts";

// A stand-in for the database: `counts` is what each `who` already has, `inserted` collects what gets counted.
function fakeDb(counts: Record<string, number>, fail = false) {
  const inserted: { kind: string; who: string }[] = [];
  const db = {
    from: () => ({
      select: () => {
        let who = "";
        const q = {
          eq: (column: string, value: string) => { if (column === "who") who = value; return q; },
          gte: () => Promise.resolve(fail ? { error: { message: "down" } } : { count: counts[who] ?? 0, error: null }),
        };
        return q;
      },
      insert: (rows: { kind: string; who: string }[]) => { inserted.push(...rows); return Promise.resolve({ error: null }); },
    }),
  };
  // deno-lint-ignore no-explicit-any
  return { db: db as any, inserted };
}

test("the caller's address is the platform's, else the first forwarded one", () => {
  assert.equal(callerAddress(new Headers({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9" })), "1.2.3.4");
  assert.equal(callerAddress(new Headers({ "x-forwarded-for": "5.6.7.8, 10.0.0.1" })), "5.6.7.8");
  assert.equal(callerAddress(new Headers()), "unknown");
});

test("a hash hides the value and ignores case", async () => {
  const a = await hashed("email:Sam@Example.com");
  assert.equal(a, await hashed("email:sam@example.com"));
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, await hashed("email:pat@example.com"));
});

test("a request under every limit goes ahead and is counted against each", async () => {
  const { db, inserted } = fakeDb({ a: 2, all: 10 });
  assert.equal(await withinLimits(db, "order", 10, [{ who: "a", max: 3 }, { who: "all", max: 60 }]), true);
  assert.deepEqual(inserted, [{ kind: "order", who: "a" }, { kind: "order", who: "all" }]);
});

test("a request at any limit is refused and not counted", async () => {
  const { db, inserted } = fakeDb({ a: 3, all: 10 });
  assert.equal(await withinLimits(db, "order", 10, [{ who: "a", max: 3 }, { who: "all", max: 60 }]), false);
  assert.deepEqual(inserted, []);
});

test("if the count can't be read, the request goes ahead", async () => {
  const { db } = fakeDb({}, true);
  assert.equal(await withinLimits(db, "order", 10, [{ who: "a", max: 3 }]), true);
});
