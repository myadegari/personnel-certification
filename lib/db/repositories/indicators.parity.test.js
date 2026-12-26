import { describe, test, expect } from "bun:test";
import mongoose from "mongoose";

import Indicator from "@/models/Indicator";
import { mongoIndicators, sqliteIndicators } from "@/lib/db/repositories/indicators";
import { allSqlite, backendFor } from "@/lib/db/repositories/registry";
import {
  assertParity,
  loadFixture,
  paritySkipReason,
  withBothBackends,
} from "@/lib/db/parity/harness";
import { openSqlite, runMigrations } from "@/lib/db/sqlite";

// Cross-backend tests are skipped unless PARITY_MONGODB_URL names a throwaway
// database: withBothBackends replaces every collection's contents with the
// fixture, and must never touch the developer's MONGODB_URL.
const skipReason = paritySkipReason();
const TIMEOUT_MS = 20_000;

const comparable = (row) => ({ pattern: row.pattern, lastNumber: row.lastNumber });

async function freshSqlite() {
  const db = await openSqlite(":memory:");
  runMigrations(db);
  return db;
}

/**
 * Loads the fixture into both backends and hands over one repository per store.
 * The Mongo side uses its own connection to PARITY_MONGODB_URL, not the app's.
 */
async function withParityRepositories(callback) {
  const connection = mongoose.createConnection(process.env.PARITY_MONGODB_URL, {
    bufferCommands: false,
    serverSelectionTimeoutMS: 8000,
  });

  try {
    await connection.asPromise();
    const model = connection.models.Indicator ?? connection.model("Indicator", Indicator.schema);

    await withBothBackends(async ({ sqlite }) => {
      await callback({
        mongo: mongoIndicators(model),
        sqlite: sqliteIndicators(sqlite),
      });
    });
  } finally {
    await connection.close();
  }
}

describe("registry", () => {
  // The standalone demo branch is SQLite-only (local file or Turso).
  test("every model resolves to SQLite", () => {
    const previous = process.env.SQLITE_MODELS;

    process.env.SQLITE_MODELS = "Indicator, Deputy";
    expect(backendFor("Indicator")).toBe("sqlite");
    expect(backendFor("Deputy")).toBe("sqlite");
    expect(backendFor("User")).toBe("sqlite");

    delete process.env.SQLITE_MODELS;
    expect(backendFor("Indicator")).toBe("sqlite");
    expect(allSqlite()).toBe(true);

    if (previous === undefined) delete process.env.SQLITE_MODELS;
    else process.env.SQLITE_MODELS = previous;
  });
});

describe("sqlite indicators (no Mongo needed)", () => {
  test("reserveNext creates at 1 then increments", async () => {
    const db = await freshSqlite();
    const repository = sqliteIndicators(db);
    const pattern = "CERT-Y1405-D07";

    expect((await repository.reserveNext(pattern)).lastNumber).toBe(1);
    expect((await repository.reserveNext(pattern)).lastNumber).toBe(2);
    expect((await repository.reserveNext(pattern)).lastNumber).toBe(3);
    expect((await repository.findByPattern(pattern)).lastNumber).toBe(3);

    db.close?.();
  });

  test("release only decrements while the number is the highest reserved", async () => {
    const db = await freshSqlite();
    const repository = sqliteIndicators(db);
    const pattern = "CERT-Y1405-D08";
    await repository.reserveNext(pattern);
    await repository.reserveNext(pattern);
    await repository.reserveNext(pattern); // lastNumber = 3

    expect(await repository.release(pattern, 2)).toBe(false); // stale, stays 3
    expect((await repository.findByPattern(pattern)).lastNumber).toBe(3);

    expect(await repository.release(pattern, 3)).toBe(true); // rolls back to 2
    expect((await repository.findByPattern(pattern)).lastNumber).toBe(2);

    expect(await repository.release(pattern, 9)).toBe(false);
    db.close?.();
  });

  test("clear empties the counters", async () => {
    const db = await freshSqlite();
    const repository = sqliteIndicators(db);
    await repository.reserveNext("A");
    await repository.reserveNext("B");

    expect(await repository.clear()).toBe(2);
    expect(await repository.findByPattern("A")).toBeNull();
    db.close?.();
  });
});

describe("indicators parity", () => {
  test.skipIf(Boolean(skipReason))(
    "reserveNext agrees across backends",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const pattern = "PARITY-CERT-D99";

        for (const expected of [1, 2, 3]) {
          const fromMongo = await mongo.reserveNext(pattern);
          const fromSqlite = await sqlite.reserveNext(pattern);
          expect(fromMongo.lastNumber).toBe(expected);
          assertParity("reserveNext", comparable(fromMongo), comparable(fromSqlite));
        }
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "a new pattern starts from an empty counter",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const pattern = "PARITY-BRAND-NEW-PATTERN";

        assertParity(
          "first reservation",
          comparable(await mongo.reserveNext(pattern)),
          comparable(await sqlite.reserveNext(pattern))
        );
        assertParity(
          "lookup after create",
          comparable(await mongo.findByPattern(pattern)),
          comparable(await sqlite.findByPattern(pattern))
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "fixture counters continue from the stored value",
    async () => {
      const fixture = loadFixture();
      const seeded = fixture.collections.indicators?.[0];
      expect(seeded?.pattern).toBeTruthy();

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity(
          "existing counter state",
          comparable(await mongo.findByPattern(seeded.pattern)),
          comparable(await sqlite.findByPattern(seeded.pattern))
        );

        assertParity(
          "continuation",
          comparable(await mongo.reserveNext(seeded.pattern)),
          comparable(await sqlite.reserveNext(seeded.pattern))
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "release compare-and-set agrees across backends",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const pattern = "PARITY-RELEASE-D01";

        for (let i = 0; i < 3; i += 1) {
          await mongo.reserveNext(pattern);
          await sqlite.reserveNext(pattern);
        }

        const stale = [await mongo.release(pattern, 2), await sqlite.release(pattern, 2)];
        assertParity("stale release return", stale[0], stale[1]);
        assertParity(
          "state after stale release",
          comparable(await mongo.findByPattern(pattern)),
          comparable(await sqlite.findByPattern(pattern))
        );

        const highest = [await mongo.release(pattern, 3), await sqlite.release(pattern, 3)];
        assertParity("highest release return", highest[0], highest[1]);
        assertParity(
          "state after highest release",
          comparable(await mongo.findByPattern(pattern)),
          comparable(await sqlite.findByPattern(pattern))
        );
      });
    },
    TIMEOUT_MS
  );
});
