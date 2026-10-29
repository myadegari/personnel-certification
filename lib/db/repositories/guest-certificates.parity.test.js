import { describe, test, expect } from "bun:test";

import GuestCertificate from "@/models/GuestCertificate";
import {
  mongoGuestCertificates,
  sqliteGuestCertificates,
  completedCountsByCourse,
} from "@/lib/db/repositories/guest-certificates";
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

const COURSE = "c".repeat(24);
const ISSUER = "b".repeat(24);

const baseGuest = {
  fullName: "مهمان آزمایشی",
  nationalId: "0012345678",
  gender: "Male",
  course: COURSE,
  issuedBy: ISSUER,
};

async function freshSqlite() {
  const db = await openSqlite(":memory:");
  runMigrations(db);
  return db;
}

async function withParityRepositories(callback) {
  await withBothBackends(async ({ sqlite }) => {
    await withParityMongoModel("GuestCertificate", GuestCertificate.schema, (model) =>
      callback({
        mongo: mongoGuestCertificates(model),
        sqlite: sqliteGuestCertificates(sqlite),
      })
    );
  });
}

const comparable = (doc) => ({
  fullName: doc.fullName,
  nationalId: doc.nationalId,
  gender: doc.gender,
  course: doc.course,
  issuedBy: doc.issuedBy,
  certificateStatus: doc.certificateStatus,
  certificateNumber: doc.certificateNumber ?? null,
});

describe("sqlite guest certificates (no Mongo needed)", () => {
  test("certificateNumber stays unique but nullable while pending", async () => {
    const db = await freshSqlite();
    const repository = sqliteGuestCertificates(db);

    // Two pending rows: the number is not assigned yet, so no conflict.
    await repository.create(baseGuest);
    await repository.create({ ...baseGuest, nationalId: "0098765432" });

    await repository.updateById(
      (await repository.findOne({ nationalId: "0012345678" }))._id,
      { certificateNumber: "40501020010001" }
    );

    const error = await repository
      .updateById((await repository.findOne({ nationalId: "0098765432" }))._id, {
        certificateNumber: "40501020010001",
      })
      .catch((e) => e);
    expect(error.code).toBe(11000);
    db.close?.();
  });

  test("completed counts group by course", async () => {
    const db = await freshSqlite();
    const repository = sqliteGuestCertificates(db);

    await repository.create({ ...baseGuest, certificateStatus: "completed" });
    await repository.create({ ...baseGuest, nationalId: "002", certificateStatus: "completed" });
    await repository.create({ ...baseGuest, nationalId: "003", certificateStatus: "pending" });
    await repository.create({ ...baseGuest, nationalId: "004", course: "d".repeat(24), certificateStatus: "completed" });

    const counts = await completedCountsByCourse([COURSE, "d".repeat(24), "missing"], repository);

    expect(counts.get(COURSE)).toBe(2);
    expect(counts.get("d".repeat(24))).toBe(1);
    expect(counts.get("missing")).toBeUndefined();
    db.close?.();
  });
});

describe("guest certificate parity", () => {
  test.skipIf(Boolean(skipReason))(
    "fixture reads and course/status filters agree",
    async () => {
      const fixture = loadFixture();
      const first = fixture.collections.guestcertificates[0];

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("count", await mongo.count(), await sqlite.count());
        assertParity(
          "findById",
          await mongo.findById(first._id.$oid),
          await sqlite.findById(first._id.$oid)
        );
        assertParity(
          "by nationalId + course",
          await mongo.find({ nationalId: first.nationalId, course: first.course.$oid }),
          await sqlite.find({ nationalId: first.nationalId, course: first.course.$oid })
        );
        assertParity(
          "completed by course",
          await mongo.find({ certificateStatus: "completed" }, { sort: { _id: 1 } }),
          await sqlite.find({ certificateStatus: "completed" }, { sort: { _id: 1 } })
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "create and the webhook's findOneAndUpdate agree",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const fromMongo = await mongo.create(baseGuest);
        const fromSqlite = await sqlite.create(baseGuest);
        assertParity("created", comparable(fromMongo), comparable(fromSqlite));

        const patch = {
          $set: { certificateStatus: "completed", certificateNumber: "40501020010009" },
        };
        assertParity(
          "webhook update",
          comparable(await mongo.findOneAndUpdate({ nationalId: baseGuest.nationalId }, patch)),
          comparable(await sqlite.findOneAndUpdate({ nationalId: baseGuest.nationalId }, patch))
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "completedCountsByCourse matches a direct count",
    async () => {
      const fixture = loadFixture();
      const courseIds = fixture.collections.guestcertificates
        .map((doc) => doc.course?.$oid)
        .filter(Boolean);

      await withParityRepositories(async ({ mongo, sqlite }) => {
        const mongoCounts = await completedCountsByCourse(courseIds, mongo);
        const sqliteCounts = await completedCountsByCourse(courseIds, sqlite);

        assertParity(
          "per-course counts",
          [...mongoCounts.entries()].sort(),
          [...sqliteCounts.entries()].sort()
        );
      });
    },
    TIMEOUT_MS
  );
});
