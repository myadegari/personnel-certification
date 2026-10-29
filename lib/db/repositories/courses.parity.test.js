import { describe, test, expect } from "bun:test";

import Course from "@/models/Course";
import { mongoCourses, sqliteCourses } from "@/lib/db/repositories/courses";
import {
  assertParity,
  loadFixture,
  paritySkipReason,
  withBothBackends,
  withParityMongoModel,
} from "@/lib/db/parity/harness";
import { openSqlite, runMigrations } from "@/lib/db/sqlite";

const skipReason = paritySkipReason();
const TIMEOUT_MS = 20_000;

async function freshSqlite() {
  const db = await openSqlite(":memory:");
  runMigrations(db);
  return db;
}

async function withParityRepositories(callback) {
  await withBothBackends(async ({ sqlite }) => {
    await withParityMongoModel("Course", Course.schema, (model) =>
      callback({ mongo: mongoCourses(model), sqlite: sqliteCourses(sqlite) })
    );
  });
}

const baseCourse = {
  courseCode: "1405-001",
  name: "دوره آزمایشی",
  date: 1790000000,
  duration: 8,
};

describe("sqlite courses (no Mongo needed)", () => {
  test("applies schema defaults on create", async () => {
    const db = await freshSqlite();
    const repository = sqliteCourses(db);

    const created = await repository.create(baseCourse);

    expect(created.visibility).toBe("PUBLIC");
    expect(created.organizingUnits).toEqual([]);
    expect(created.organizingUnit).toBe("");
    expect(created.__v).toBe(0);
    expect(created.createdAt instanceof Date).toBe(true);
    expect(created._id).toMatch(/^[0-9a-f]{24}$/);
    db.close?.();
  });

  test("stores organizingUnits as JSON and reads arrays back", async () => {
    const db = await freshSqlite();
    const repository = sqliteCourses(db);

    const created = await repository.create({
      ...baseCourse,
      organizingUnits: ["واحد الف", "واحد ب"],
    });

    expect(created.organizingUnits).toEqual(["واحد الف", "واحد ب"]);
    expect((await repository.findById(created._id)).organizingUnits).toEqual([
      "واحد الف",
      "واحد ب",
    ]);
    db.close?.();
  });

  test("rejects a duplicate courseCode as a duplicate key", async () => {
    const db = await freshSqlite();
    const repository = sqliteCourses(db);
    await repository.create(baseCourse);

    const error = await repository.create({ ...baseCourse, name: "دوم" }).catch((e) => e);

    expect(error.code).toBe(11000);
    expect(error.keyValue).toEqual({ courseCode: "1405-001" });
    db.close?.();
  });

  test("rejects a missing required field with a ValidationError", async () => {
    const db = await freshSqlite();
    const repository = sqliteCourses(db);

    const error = await repository.create({ name: "بدون کد" }).catch((e) => e);

    expect(error.name).toBe("ValidationError");
    expect(Object.keys(error.errors)).toContain("courseCode");
    db.close?.();
  });

  test("$or on signatory fields, $in on stamps and $exists on courseSeq", async () => {
    const db = await freshSqlite();
    const repository = sqliteCourses(db);

    const mine = await repository.create({ ...baseCourse, signatory: "a".repeat(24) });
    const stamped = await repository.create({
      ...baseCourse,
      courseCode: "1405-002",
      unitStamp2: "b".repeat(24),
    });
    await repository.create({ ...baseCourse, courseCode: "1405-003" });

    expect(await repository.count({ $or: [{ signatory: "a".repeat(24) }, { signatory2: "a".repeat(24) }] })).toBe(1);
    expect(await repository.count({ $or: [{ unitStamp: { $in: ["b".repeat(24)] } }, { unitStamp2: { $in: ["b".repeat(24)] } }] })).toBe(1);
    expect(await repository.count({ courseSeq: { $exists: false } })).toBe(3);

    expect(mine.courseSeq).toBeNull();
    expect(stamped.unitStamp2).toBe("b".repeat(24));
    db.close?.();
  });

  test("findOneAndUpdate claims a course sequence only once", async () => {
    const db = await freshSqlite();
    const repository = sqliteCourses(db);
    const course = await repository.create({ ...baseCourse, deputy: "c".repeat(24) });

    const claimed = await repository.findOneAndUpdate(
      {
        _id: course._id,
        $or: [{ courseSeq: { $exists: false } }, { courseSeqDeputy: { $ne: "c".repeat(24) } }],
      },
      { $set: { courseSeq: 7, courseSeqDeputy: "c".repeat(24) } }
    );

    expect(claimed.courseSeq).toBe(7);
    expect(claimed.courseSeqDeputy).toBe("c".repeat(24));

    const again = await repository.findOneAndUpdate(
      {
        _id: course._id,
        $or: [{ courseSeq: { $exists: false } }, { courseSeqDeputy: { $ne: "c".repeat(24) } }],
      },
      { $set: { courseSeq: 8 } }
    );
    expect(again).toBeNull();
    db.close?.();
  });

  test("sort, limit and select shape the result", async () => {
    const db = await freshSqlite();
    const repository = sqliteCourses(db);
    await repository.create({ ...baseCourse, courseCode: "a", date: 2 });
    await repository.create({ ...baseCourse, courseCode: "b", date: 3 });

    const rows = await repository.find({}, { sort: { date: -1 }, limit: 1, select: "_id name date" });

    expect(rows).toHaveLength(1);
    expect(rows[0].courseCode).toBeUndefined();
    expect(Object.keys(rows[0]).sort()).toEqual(["_id", "date", "name"]);
    db.close?.();
  });
});

describe("courses parity", () => {
  test.skipIf(Boolean(skipReason))(
    "list, count and select agree on the fixture",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("count", await mongo.count(), await sqlite.count());
        assertParity(
          "find by date desc",
          await mongo.find({}, { sort: { date: -1 }, limit: 4 }),
          await sqlite.find({}, { sort: { date: -1 }, limit: 4 })
        );
        assertParity(
          "select",
          await mongo.find({}, { select: "_id name courseSeq date" }),
          await sqlite.find({}, { select: "_id name courseSeq date" })
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "filters agree: $or, $in, $exists, $ne, ranges",
    async () => {
      const fixture = loadFixture();
      const signatory = fixture.collections.courses.find((c) => c.signatory)?.signatory?.$oid;

      await withParityRepositories(async ({ mongo, sqlite }) => {
        const filters = [
          {},
          { visibility: "DEPUTY" },
          { $or: [{ signatory }, { signatory2: signatory }] },
          { courseSeq: { $exists: false } },
          { courseSeq: { $ne: null } },
          { date: { $gte: 0 } },
        ];

        for (const filter of filters) {
          assertParity(
            `filter ${JSON.stringify(filter)}`,
            await mongo.find(filter, { sort: { _id: 1 } }),
            await sqlite.find(filter, { sort: { _id: 1 } })
          );
        }
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "findById / findByIds / exists agree",
    async () => {
      const fixture = loadFixture();
      const ids = fixture.collections.courses.slice(0, 2).map((doc) => doc._id.$oid);

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("findById", await mongo.findById(ids[0]), await sqlite.findById(ids[0]));
        assertParity(
          "findByIds",
          [...(await mongo.findByIds(ids))].sort(),
          [...(await sqlite.findByIds(ids))].sort()
        );
        assertParity("exists", await mongo.exists(ids[0]), await sqlite.exists(ids[0]));
        assertParity("missing", await mongo.exists("f".repeat(24)), await sqlite.exists("f".repeat(24)));
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "create, duplicate courseCode and update agree",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const payload = {
          courseCode: "PARITY-1",
          name: "دوره پاریتی",
          date: 1791234567,
          duration: 4,
          organizingUnits: ["واحد"],
        };

        // Separate creates mint their own ids and timestamps on each side.
        const comparable = (doc) => ({
          courseCode: doc.courseCode,
          name: doc.name,
          date: doc.date,
          duration: doc.duration,
          organizingUnits: doc.organizingUnits,
          visibility: doc.visibility,
          organizingUnit: doc.organizingUnit,
          __v: doc.__v,
        });

        const fromMongo = await mongo.create(payload);
        const fromSqlite = await sqlite.create(payload);
        assertParity("created course", comparable(fromMongo), comparable(fromSqlite));

        const mongoError = await mongo.create({ ...payload, name: "تکراری" }).catch((e) => e);
        const sqliteError = await sqlite.create({ ...payload, name: "تکراری" }).catch((e) => e);
        assertParity(
          "duplicate",
          { code: mongoError.code, keyValue: mongoError.keyValue },
          { code: sqliteError.code, keyValue: sqliteError.keyValue }
        );

        const patch = { name: "نام تازه", visibility: "DEPUTY" };
        const updatedMongo = await mongo.updateById(fromMongo._id, patch);
        const updatedSqlite = await sqlite.updateById(fromSqlite._id, patch);
        // Ids and timestamps are per-store by construction; the patch result is
        // what must match.
        assertParity(
          "updated",
          { name: updatedMongo.name, visibility: updatedMongo.visibility, seq: updatedMongo.courseSeq },
          { name: updatedSqlite.name, visibility: updatedSqlite.visibility, seq: updatedSqlite.courseSeq }
        );
        assertParity(
          "touched updatedAt",
          updatedMongo.updatedAt > fromMongo.updatedAt,
          updatedSqlite.updatedAt > fromSqlite.updatedAt
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "delete and deleteMany agree",
    async () => {
      const fixture = loadFixture();
      const id = fixture.collections.courses[0]._id.$oid;

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("deleteById", await mongo.deleteById(id), await sqlite.deleteById(id));
        assertParity("deleteMany", await mongo.deleteMany({ visibility: "DEPUTY" }), await sqlite.deleteMany({ visibility: "DEPUTY" }));
        assertParity("count after", await mongo.count(), await sqlite.count());
      });
    },
    TIMEOUT_MS
  );
});
