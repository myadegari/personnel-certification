import { describe, test, expect } from "bun:test";

import Enrollment from "@/models/Enrollment";
import {
  mongoEnrollments,
  sqliteEnrollments,
  countByStatus,
  monthlyCounts,
  countByCourse,
  topCourses,
  LIVE_ENROLLMENT_FILTER,
} from "@/lib/db/repositories/enrollments";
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

const USER = "a".repeat(24);
const COURSE = "c".repeat(24);

async function freshSqlite() {
  const db = await openSqlite(":memory:");
  runMigrations(db);
  return db;
}

async function withParityRepositories(callback) {
  await withBothBackends(async ({ sqlite }) => {
    await withParityMongoModel("Enrollment", Enrollment.schema, (model) =>
      callback({ mongo: mongoEnrollments(model), sqlite: sqliteEnrollments(sqlite) })
    );
  });
}

const comparable = (doc) => ({
  status: doc.status,
  user: doc.user,
  course: doc.course,
  certificateStatus: doc.certificateStatus ?? null,
  metadata: doc.metadata,
});

describe("sqlite enrollments (no Mongo needed)", () => {
  test("rejects a duplicate (user, course) pair the way mongoose does", async () => {
    const db = await freshSqlite();
    const repository = sqliteEnrollments(db);
    await repository.create({ user: USER, course: COURSE });

    const error = await repository
      .create({ user: USER, course: COURSE })
      .catch((e) => e);

    expect(error.code).toBe(11000);
    expect(error.keyValue).toEqual({ user: USER, course: COURSE });
    db.close?.();
  });

  test("filters the soft-delete marker on the nested metadata path", async () => {
    const db = await freshSqlite();
    const repository = sqliteEnrollments(db);

    await repository.create({ user: USER, course: COURSE });
    await repository.create({
      user: "b".repeat(24),
      course: COURSE,
      metadata: { courseStatus: "PERISH" },
    });

    expect(await repository.count({ course: COURSE, ...LIVE_ENROLLMENT_FILTER })).toBe(1);
    expect(await repository.count({ course: COURSE })).toBe(2);

    // $set on a nested path patches one key instead of replacing the column.
    const target = await repository.findOne({ user: USER });
    await repository.updateById(target._id, { "metadata.courseStatus": "PERISH" });
    expect((await repository.findById(target._id)).metadata).toEqual({ courseStatus: "PERISH" });
    db.close?.();
  });

  test("counts by status, course and month", async () => {
    const db = await freshSqlite();
    const repository = sqliteEnrollments(db);

    await repository.create({ user: USER, course: COURSE, status: "APPROVED" });
    await repository.create({
      user: "b".repeat(24),
      course: COURSE,
      status: "APPROVED",
      createdAt: new Date("2026-02-10T00:00:00Z"),
    });
    await repository.create({ user: "d".repeat(24), course: COURSE, status: "PENDING" });

    expect(await countByStatus(repository)).toEqual({ APPROVED: 2, PENDING: 1 });
    expect((await countByCourse(repository, { courseIds: [COURSE] })).get(COURSE)).toBe(3);
    expect(
      (await countByCourse(repository, { match: { status: "APPROVED" } })).get(COURSE)
    ).toBe(2);

    const months = await monthlyCounts(repository, { since: new Date("2000-01-01T00:00:00Z") });
    expect(months.get("2026-02")).toBe(1);
    expect((await topCourses(repository, { limit: 5 }))[0]).toEqual({
      courseId: COURSE,
      count: 3,
    });
    db.close?.();
  });
});

describe("enrollment parity", () => {
  test.skipIf(Boolean(skipReason))(
    "tier-1 reads and the soft-delete filter agree",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("count", await mongo.count(), await sqlite.count());
        assertParity(
          "live only",
          await mongo.find(LIVE_ENROLLMENT_FILTER, { sort: { _id: 1 } }),
          await sqlite.find(LIVE_ENROLLMENT_FILTER, { sort: { _id: 1 } })
        );
        assertParity(
          "by status",
          await mongo.find({ status: "APPROVED" }, { sort: { _id: 1 } }),
          await sqlite.find({ status: "APPROVED" }, { sort: { _id: 1 } })
        );
        assertParity(
          "certificateUrl $nin",
          await mongo.count({ certificateUrl: { $nin: [null, ""] } }),
          await sqlite.count({ certificateUrl: { $nin: [null, ""] } })
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "countByStatus / countByCourse / topCourses agree on the fixture",
    async () => {
      const fixture = loadFixture();
      const courseIds = fixture.collections.enrollments.map((doc) => doc.course.$oid);

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("by status", await countByStatus(mongo), await countByStatus(sqlite));
        assertParity(
          "by course",
          [...(await countByCourse(mongo, { courseIds })).entries()].sort(),
          [...(await countByCourse(sqlite, { courseIds })).entries()].sort()
        );
        assertParity(
          "approved by course",
          [...(await countByCourse(mongo, { match: { status: "APPROVED" } })).entries()].sort(),
          [...(await countByCourse(sqlite, { match: { status: "APPROVED" } })).entries()].sort()
        );
        assertParity(
          "top courses",
          await topCourses(mongo, { limit: 5 }),
          await topCourses(sqlite, { limit: 5 })
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "monthlyCounts agree (UTC buckets)",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const since = new Date("2000-01-01T00:00:00Z");
        assertParity(
          "months",
          [...(await monthlyCounts(mongo, { since })).entries()].sort(),
          [...(await monthlyCounts(sqlite, { since })).entries()].sort()
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "create, duplicate guard, update and delete agree",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const payload = { user: USER, course: COURSE, status: "PENDING" };

        const fromMongo = await mongo.create(payload);
        const fromSqlite = await sqlite.create(payload);
        assertParity("created", comparable(fromMongo), comparable(fromSqlite));

        const mongoError = await mongo.create(payload).catch((e) => e);
        const sqliteError = await sqlite.create(payload).catch((e) => e);
        assertParity(
          "duplicate",
          { code: mongoError.code, keyValue: mongoError.keyValue },
          { code: sqliteError.code, keyValue: sqliteError.keyValue }
        );

        assertParity(
          "approved",
          comparable(await mongo.updateById(fromMongo._id, { status: "APPROVED" })),
          comparable(await sqlite.updateById(fromSqlite._id, { status: "APPROVED" }))
        );

        assertParity(
          "deleted",
          comparable(await mongo.deleteById(fromMongo._id)),
          comparable(await sqlite.deleteById(fromSqlite._id))
        );
      });
    },
    TIMEOUT_MS
  );
});
