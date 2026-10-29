import { describe, test, expect } from "bun:test";

import { encode, decodeForMongo, decodeForSqlite } from "./extended-json.js";
import { canonicalize, diff, normalize, sortById } from "./normalize.js";
import { deriveTableSpec } from "./schema.js";
import { loadFixtureIntoSqlite } from "./loaders.js";
import { openSqlite, runMigrations } from "../sqlite.js";
import { assertParity } from "./harness.js";
import { isValidId, newId, idTimestamp } from "../ids.js";

// Stand-in for a BSON ObjectId: the harness only relies on _bsontype/toHexString.
const oid = (hex) => ({ _bsontype: "ObjectId", toHexString: () => hex });

const USER_ID = "65f1a2b3c4d5e6f7a8b9c0d1";
const COURSE_ID = "65f1a2b3c4d5e6f7a8b9c0d2";
const CREATED = Date.UTC(2026, 0, 15, 10, 30);

// Deliberately collections that no migration creates: this suite covers the
// Phase 0 fallback (derive a throwaway table from the documents). The real
// tables are owned by lib/db/migrations/*.sql since Phase 2.
const FIXTURE = {
  collections: {
    people: [
      {
        _id: { $oid: USER_ID },
        firstName: "علی",
        lastName: "محمدی",
        role: "USER",
        isActive: true,
        loginCount: 3,
        createdAt: { $date: CREATED },
      },
    ],
    classes: [
      {
        _id: { $oid: COURSE_ID },
        name: "دوره آزمایشی",
        capacity: 20,
        tags: ["a", "b"],
        signatory: { $oid: USER_ID },
      },
    ],
  },
};

describe("extended json", () => {
  test("encodes BSON types into lossless markers", () => {
    expect(encode({ _id: oid(USER_ID), at: new Date(CREATED) })).toEqual({
      _id: { $oid: USER_ID },
      at: { $date: CREATED },
    });
  });

  test("drops undefined fields so fixtures stay comparable", () => {
    expect(encode({ a: 1, b: undefined })).toEqual({ a: 1 });
  });

  test("decodes for SQLite as scalars", () => {
    expect(decodeForSqlite({ $oid: USER_ID })).toBe(USER_ID);
    expect(decodeForSqlite({ $date: CREATED })).toBe(CREATED);
    expect(decodeForSqlite({ $long: "12" })).toBe(12);
    expect(decodeForSqlite(["x", { $oid: USER_ID }])).toBe(`["x","${USER_ID}"]`);
  });

  test("decodes for Mongo back into ObjectId instances", () => {
    class FakeObjectId {
      constructor(hex) {
        this.hex = hex;
        this._bsontype = "ObjectId";
      }
      toHexString() {
        return this.hex;
      }
    }
    const value = decodeForMongo({ $oid: USER_ID }, FakeObjectId);
    expect(value).toBeInstanceOf(FakeObjectId);
    expect(value.hex).toBe(USER_ID);
    expect(decodeForMongo({ $date: CREATED }, FakeObjectId)).toBeInstanceOf(Date);
  });
});

describe("normalize", () => {
  test("flattens ObjectId, Date and nested shapes onto one plain form", () => {
    expect(normalize({ _id: oid(USER_ID), at: new Date(CREATED) })).toEqual({
      _id: USER_ID,
      at: CREATED,
    });
  });

  test("sorts keys so snapshot files diff cleanly", () => {
    expect(canonicalize({ b: 1, a: 2 })).toBe(canonicalize({ a: 2, b: 1 }));
  });

  test("treats 1 and 1.0 identically (mongoose double vs SQLite INTEGER)", () => {
    expect(diff({ count: 1 }, { count: 1.0 })).toEqual([]);
  });

  test("reports a readable path per difference", () => {
    const differences = diff({ a: { b: 1 } }, { a: { b: 2 } });
    expect(differences).toEqual(["$.a.b: 1 vs 2"]);
  });

  test("reports missing fields on either side", () => {
    expect(diff({ a: 1 }, {})).toEqual(["$.a: missing on right"]);
    expect(diff({}, { a: 1 })).toEqual(["$.a: missing on left"]);
  });

  test("sorts row sets by id for order-insensitive comparisons", () => {
    expect(sortById([{ id: "b" }, { id: "a" }]).map((row) => row.id)).toEqual(["a", "b"]);
  });
});

describe("provisional schema", () => {
  test("infers column types from fixture documents", () => {
    const spec = deriveTableSpec("people", FIXTURE.collections.people);
    const byName = Object.fromEntries(spec.columns.map((c) => [c.name, c.type]));
    expect(byName).toEqual({
      createdAt: "INTEGER",
      firstName: "TEXT",
      isActive: "INTEGER",
      lastName: "TEXT",
      loginCount: "INTEGER",
      role: "TEXT",
    });
  });

  test("widens a field to TEXT when documents disagree", () => {
    const spec = deriveTableSpec("mixed", [{ n: 1 }, { n: "one" }]);
    expect(spec.columns).toEqual([{ name: "n", type: "TEXT" }]);
  });

  test("stores nested values as JSON text columns", () => {
    const spec = deriveTableSpec("classes", FIXTURE.collections.classes);
    const byName = Object.fromEntries(spec.columns.map((c) => [c.name, c.type]));
    expect(byName.tags).toBe("TEXT");
    expect(byName.signatory).toBe("TEXT");
  });
});

describe("sqlite fixture loader", () => {
  test("creates a table per collection and round-trips the documents", async () => {
    const { db, written } = await loadFixtureIntoSqlite(FIXTURE, await openSqlite(":memory:"));

    expect(written).toEqual({ people: 1, classes: 1 });

    const user = db.prepare('SELECT * FROM "people"').get();
    expect(user).toEqual({
      id: USER_ID,
      firstName: "علی",
      lastName: "محمدی",
      role: "USER",
      isActive: 1,
      loginCount: 3,
      createdAt: CREATED,
    });

    const course = db.prepare('SELECT * FROM "classes"').get();
    expect(course.signatory).toBe(USER_ID);
    expect(JSON.parse(course.tags)).toEqual(["a", "b"]);

    db.close?.();
  });

  test("is idempotent for the same fixture", async () => {
    const { db } = await loadFixtureIntoSqlite(FIXTURE, await openSqlite(":memory:"));
    await loadFixtureIntoSqlite(FIXTURE, db);
    expect(db.prepare('SELECT COUNT(*) AS n FROM "people"').get().n).toBe(1);
    db.close?.();
  });

  test("runs migrations when a directory exists", async () => {
    const db = await openSqlite(":memory:");
    expect(Array.isArray(runMigrations(db))).toBe(true);
    db.close?.();
  });
});

describe("assertParity", () => {
  test("passes for equal values across shapes", () => {
    expect(() =>
      assertParity("users.findById", { _id: oid(USER_ID) }, { _id: USER_ID })
    ).not.toThrow();
  });

  test("fails with the differing paths", () => {
    expect(() => assertParity("courses.count", { count: 3 }, { count: 4 })).toThrow(
      /\$.count: 3 vs 4/
    );
  });
});

describe("ids", () => {
  test("generates 24 hex chars that sort chronologically", () => {
    const first = newId();
    const second = newId();
    expect(isValidId(first)).toBe(true);
    expect(first).toMatch(/^[0-9a-f]{24}$/);
    expect(first <= second).toBe(true);
  });

  test("encodes the creation second in the prefix", () => {
    const stamp = idTimestamp(newId());
    expect(Math.abs(Date.now() - stamp)).toBeLessThan(5000);
  });
});
