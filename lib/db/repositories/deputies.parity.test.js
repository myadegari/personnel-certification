import { describe, test, expect } from "bun:test";

import Deputy from "@/models/Deputy";
import { mongoDeputies, sqliteDeputies, asDeputy } from "@/lib/db/repositories/deputies";
import {
  assertParity,
  loadFixture,
  paritySkipReason,
  withBothBackends,
  withParityMongoModel,
} from "@/lib/db/parity/harness";
import { normalize } from "@/lib/db/parity/normalize";
import { openSqlite, runMigrations } from "@/lib/db/sqlite";

const skipReason = paritySkipReason();
const TIMEOUT_MS = 20_000;

const comparable = (row) => ({ name: row.name, number: row.number, units: row.units });
const errorShape = (error) => ({
  code: error?.code ?? null,
  name: error?.name ?? null,
  keyValue: normalize(error?.keyValue ?? null),
});

async function freshSqlite() {
  const db = await openSqlite(":memory:");
  runMigrations(db);
  return db;
}

async function withParityRepositories(callback) {
  await withBothBackends(async ({ sqlite }) => {
    await withParityMongoModel("Deputy", Deputy.schema, (model) =>
      callback({
        mongo: mongoDeputies(model),
        sqlite: sqliteDeputies(sqlite),
      })
    );
  });
}

describe("sqlite deputies (no Mongo needed)", () => {
  test("stores units as JSON and reads them back", async () => {
    const db = await freshSqlite();
    const repository = sqliteDeputies(db);

    const created = await repository.create({
      name: "معاونت آزمایشی",
      number: 7,
      units: ["واحد الف", "واحد ب"],
    });

    expect(created.units).toEqual(["واحد الف", "واحد ب"]);
    expect((await repository.findById(created.id)).units).toEqual(["واحد الف", "واحد ب"]);
    db.close?.();
  });

  test("rejects a duplicate number as a duplicate key", async () => {
    const db = await freshSqlite();
    const repository = sqliteDeputies(db);
    await repository.create({ name: "اول", number: 3, units: [] });

    const error = await repository.create({ name: "دوم", number: 3, units: [] }).catch((e) => e);

    expect(error.code).toBe(11000);
    // Only the offending column, matching mongoose's keyValue for this index.
    expect(error.keyValue).toEqual({ number: 3 });
    db.close?.();
  });

  test("rejects an empty name with a ValidationError", async () => {
    const db = await freshSqlite();
    const repository = sqliteDeputies(db);

    const error = await repository.create({ name: "  ", number: 4, units: [] }).catch((e) => e);

    expect(error.name).toBe("ValidationError");
    expect(Object.keys(error.errors)).toEqual(["name"]);
    db.close?.();
  });

  test("updateById patches only the provided fields", async () => {
    const db = await freshSqlite();
    const repository = sqliteDeputies(db);
    const created = await repository.create({ name: "قدیمی", number: 5, units: ["الف"] });

    const renamed = await repository.updateById(created.id, { name: "جدید" });

    expect(renamed.name).toBe("جدید");
    expect(renamed.number).toBe(5);
    expect(renamed.units).toEqual(["الف"]);
    db.close?.();
  });

  test("asDeputy keeps the mongoose document shape callers expect", () => {
    expect(asDeputy({ id: "a".repeat(24), name: "م", number: null, units: [] })).toMatchObject({
      _id: "a".repeat(24),
      name: "م",
      number: null,
      units: [],
    });
  });
});

describe("deputies parity", () => {
  test.skipIf(Boolean(skipReason))(
    "list returns the same order and fields",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const mongoRows = await mongo.list({ sort: { number: 1 } });
        const sqliteRows = await sqlite.list({ sort: { number: 1 } });

        assertParity(
          "list by number",
          mongoRows.map(comparable),
          sqliteRows.map(comparable)
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "findById / findByIds / exists agree on fixture rows",
    async () => {
      const fixture = loadFixture();
      const ids = fixture.collections.deputies.slice(0, 2).map((doc) => doc._id.$oid);

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity(
          "findById",
          comparable(await mongo.findById(ids[0])),
          comparable(await sqlite.findById(ids[0]))
        );

        const mongoMany = await mongo.findByIds(ids);
        const sqliteMany = await sqlite.findByIds(ids);
        assertParity(
          "findByIds",
          ids.map((id) => comparable(mongoMany.get(id))),
          ids.map((id) => comparable(sqliteMany.get(id)))
        );

        assertParity("exists true", await mongo.exists(ids[0]), await sqlite.exists(ids[0]));
        assertParity(
          "exists false",
          await mongo.exists("f".repeat(24)),
          await sqlite.exists("f".repeat(24))
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "maxNumber agrees (used to assign the next deputy number)",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("maxNumber", await mongo.maxNumber(), await sqlite.maxNumber());
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "create agrees and duplicate numbers fail identically",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const payload = { name: "معاونت پاریتی", number: 90, units: ["واحد"] };

        const fromMongo = await mongo.create(payload);
        const fromSqlite = await sqlite.create(payload);
        assertParity("created deputy", comparable(fromMongo), comparable(fromSqlite));

        const mongoError = await mongo.create({ ...payload, name: "تکراری" }).catch((e) => e);
        const sqliteError = await sqlite.create({ ...payload, name: "تکراری" }).catch((e) => e);

        expect(mongoError.code).toBe(11000);
        assertParity("duplicate number", errorShape(mongoError), errorShape(sqliteError));
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "updateById agrees",
    async () => {
      const fixture = loadFixture();
      const seeded = fixture.collections.deputies[0];

      await withParityRepositories(async ({ mongo, sqlite }) => {
        const patch = { name: "نام ویرایش‌شده", units: ["واحد نو"] };

        assertParity(
          "updated deputy",
          comparable(await mongo.updateById(seeded._id.$oid, patch)),
          comparable(await sqlite.updateById(seeded._id.$oid, patch))
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "deleteById agrees",
    async () => {
      const fixture = loadFixture();
      const seeded = fixture.collections.deputies[1];

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity(
          "deleted deputy",
          comparable(await mongo.deleteById(seeded._id.$oid)),
          comparable(await sqlite.deleteById(seeded._id.$oid))
        );
        assertParity("count after delete", await mongo.count(), await sqlite.count());
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "clear empties both stores",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("cleared", await mongo.clear(), await sqlite.clear());
        assertParity("remaining", await mongo.count(), await sqlite.count());
      });
    },
    TIMEOUT_MS
  );
});
