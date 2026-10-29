import { describe, test, expect } from "bun:test";

import IndicatorUsage from "@/models/IndicatorUsage";
import {
  mongoIndicatorUsages,
  sqliteIndicatorUsages,
} from "@/lib/db/repositories/indicator-usages";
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

// Distinct 24-hex ids that cannot collide with the fixture rows.
const IND_A = "aaaaaaaaaaaaaaaaaaaaaaaa";
const IND_B = "bbbbbbbbbbbbbbbbbbbbbbbb";
const ENROLLMENT_A = "cccccccccccccccccccccccc";
const GUEST_A = "eeeeeeeeeeeeeeeeeeeeeeee";
const GUEST_B = "ffffffffffffffffffffffff";

const comparable = (row) => ({
  indicator: row.indicator,
  number: row.number,
  enrollment: row.enrollment,
  guestCertificate: row.guestCertificate,
  fullCertificateId: row.fullCertificateId,
});

const errorShape = (error) => ({
  code: error?.code ?? null,
  keyValue: normalize(error?.keyValue ?? null),
});

async function freshSqlite() {
  const db = await openSqlite(":memory:");
  runMigrations(db);
  return db;
}

async function withParityRepositories(callback) {
  await withBothBackends(async ({ sqlite }) => {
    await withParityMongoModel("IndicatorUsage", IndicatorUsage.schema, (model) =>
      callback({
        mongo: mongoIndicatorUsages(model),
        sqlite: sqliteIndicatorUsages(sqlite),
      })
    );
  });
}

const usage = (overrides = {}) => ({
  indicator: IND_A,
  number: 1,
  fullCertificateId: "40501020001",
  ...overrides,
});

describe("sqlite indicator usages (no Mongo needed)", () => {
  test("stores an enrollment issuance", async () => {
    const db = await freshSqlite();
    const repository = sqliteIndicatorUsages(db);

    const stored = await repository.create(
      usage({ enrollment: ENROLLMENT_A, fullCertificateId: "40501020001" })
    );

    expect(stored.enrollment).toBe(ENROLLMENT_A);
    expect(stored.indicator).toBe(IND_A);
    expect(stored.number).toBe(1);
    expect(stored.fullCertificateId).toBe("40501020001");
    expect(stored.createdAt).toBeGreaterThan(0);
    expect(await repository.count()).toBe(1);

    db.close?.();
  });

  test("rejects a repeated (indicator, number) as a duplicate key", async () => {
    const db = await freshSqlite();
    const repository = sqliteIndicatorUsages(db);
    await repository.create(usage({ number: 1, enrollment: ENROLLMENT_A }));

    const error = await repository
      .create(usage({ number: 1, guestCertificate: GUEST_A }))
      .catch((err) => err);

    expect(error.code).toBe(11000);
    expect(error.keyValue).toEqual({ indicator: IND_A, number: 1 });

    db.close?.();
  });

  test("rejects a second certificate for the same enrollment", async () => {
    const db = await freshSqlite();
    const repository = sqliteIndicatorUsages(db);
    await repository.create(usage({ number: 1, enrollment: ENROLLMENT_A }));

    const error = await repository
      .create(usage({ number: 2, enrollment: ENROLLMENT_A }))
      .catch((err) => err);

    expect(error.code).toBe(11000);
    expect(error.keyValue).toEqual({ enrollment: ENROLLMENT_A });

    db.close?.();
  });

  test("allows many guest certificates (sparse enrollment)", async () => {
    const db = await freshSqlite();
    const repository = sqliteIndicatorUsages(db);

    await repository.create(usage({ number: 1, guestCertificate: GUEST_A }));
    await repository.create(usage({ number: 2, guestCertificate: GUEST_B }));

    expect(await repository.count()).toBe(2);
    db.close?.();
  });

  test("clear empties the ledger", async () => {
    const db = await freshSqlite();
    const repository = sqliteIndicatorUsages(db);
    await repository.create(usage({ number: 1, guestCertificate: GUEST_A }));

    expect(await repository.clear()).toBe(1);
    expect(await repository.count()).toBe(0);
    db.close?.();
  });
});

describe("indicator usages parity", () => {
  test.skipIf(Boolean(skipReason))(
    "create agrees across backends",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const stored = {
          enrollment: ENROLLMENT_A,
          fullCertificateId: "40501020001",
        };

        const fromMongo = await mongo.create(usage({ ...stored, number: 1 }));
        const fromSqlite = await sqlite.create(usage({ ...stored, number: 1 }));

        assertParity("created row", comparable(fromMongo), comparable(fromSqlite));
        assertParity(
          "lookup by enrollment",
          comparable(await mongo.findByEnrollment(ENROLLMENT_A)),
          comparable(await sqlite.findByEnrollment(ENROLLMENT_A))
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "duplicate (indicator, number) fails identically",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        await mongo.create(usage({ number: 1, enrollment: ENROLLMENT_A }));
        await sqlite.create(usage({ number: 1, enrollment: ENROLLMENT_A }));

        const mongoError = await mongo
          .create(usage({ number: 1, guestCertificate: GUEST_A }))
          .catch((err) => err);
        const sqliteError = await sqlite
          .create(usage({ number: 1, guestCertificate: GUEST_A }))
          .catch((err) => err);

        expect(mongoError.code).toBe(11000);
        assertParity("duplicate number", errorShape(mongoError), errorShape(sqliteError));
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "duplicate enrollment fails identically",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        await mongo.create(usage({ number: 1, enrollment: ENROLLMENT_A }));
        await sqlite.create(usage({ number: 1, enrollment: ENROLLMENT_A }));

        const mongoError = await mongo
          .create(usage({ number: 2, enrollment: ENROLLMENT_A }))
          .catch((err) => err);
        const sqliteError = await sqlite
          .create(usage({ number: 2, enrollment: ENROLLMENT_A }))
          .catch((err) => err);

        expect(mongoError.code).toBe(11000);
        assertParity("duplicate enrollment", errorShape(mongoError), errorShape(sqliteError));
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "guest certificates with a null enrollment are both allowed",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const firstMongo = await mongo.create(usage({ number: 1, guestCertificate: GUEST_A }));
        const firstSqlite = await sqlite.create(usage({ number: 1, guestCertificate: GUEST_A }));
        const secondMongo = await mongo.create(usage({ number: 2, guestCertificate: GUEST_B }));
        const secondSqlite = await sqlite.create(usage({ number: 2, guestCertificate: GUEST_B }));

        assertParity("first guest", comparable(firstMongo), comparable(firstSqlite));
        assertParity("second guest", comparable(secondMongo), comparable(secondSqlite));
        assertParity("row counts", await mongo.count(), await sqlite.count());
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "fixture ledger is readable through both stores",
    async () => {
      const fixture = loadFixture();
      const seeded = fixture.collections.indicatorusages?.find((doc) => doc.enrollment);
      expect(seeded).toBeTruthy();

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity(
          "seeded lookup by enrollment",
          comparable(await mongo.findByEnrollment(seeded.enrollment.$oid)),
          comparable(await sqlite.findByEnrollment(seeded.enrollment.$oid))
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "clear empties both stores",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const mongoCleared = await mongo.clear();
        const sqliteCleared = await sqlite.clear();

        assertParity("cleared counts", mongoCleared, sqliteCleared);
        assertParity("remaining rows", await mongo.count(), await sqlite.count());
      });
    },
    TIMEOUT_MS
  );
});
