import { describe, test, expect } from "bun:test";

import Certificate from "@/models/Certificate";
import { mongoCertificates, sqliteCertificates } from "@/lib/db/repositories/certificates";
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

const snapshot = {
  certificationId: "e".repeat(24),
  kind: "enrollment",
  certificateNumber: "40501020010001",
  issuedAt: "1405/02/10",
  data: { fullName: "علی محمدی", courseName: "دوره", org: "معاونت" },
};

async function freshSqlite() {
  const db = await openSqlite(":memory:");
  runMigrations(db);
  return db;
}

async function withParityRepositories(callback) {
  await withBothBackends(async ({ sqlite }) => {
    await withParityMongoModel("Certificate", Certificate.schema, (model) =>
      callback({ mongo: mongoCertificates(model), sqlite: sqliteCertificates(sqlite) })
    );
  });
}

describe("sqlite certificates (no Mongo needed)", () => {
  test("round-trips the render-data snapshot", async () => {
    const db = await freshSqlite();
    const repository = sqliteCertificates(db);

    const created = await repository.create(snapshot);

    expect(created.data).toEqual(snapshot.data);
    expect(created.status).toBe("issued");
    expect((await repository.findById(created._id)).data).toEqual(snapshot.data);
    db.close?.();
  });

  test("rejects a duplicate certificationId as a duplicate key", async () => {
    const db = await freshSqlite();
    const repository = sqliteCertificates(db);
    await repository.create(snapshot);

    const error = await repository.create({ ...snapshot, kind: "guest" }).catch((e) => e);

    expect(error.code).toBe(11000);
    expect(error.keyValue).toEqual({ certificationId: snapshot.certificationId });
    db.close?.();
  });

  test("requires the render data", async () => {
    const db = await freshSqlite();
    const repository = sqliteCertificates(db);

    const error = await repository.create({ ...snapshot, data: undefined }).catch((e) => e);

    expect(error.name).toBe("ValidationError");
    expect(Object.keys(error.errors)).toContain("data");
    db.close?.();
  });
});

describe("certificates parity", () => {
  test.skipIf(Boolean(skipReason))(
    "fixture lookup by certificationId agrees",
    async () => {
      const fixture = loadFixture();
      const id = fixture.collections.certificates[0].certificationId;

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("count", await mongo.count(), await sqlite.count());
        assertParity(
          "findOne",
          await mongo.findOne({ certificationId: id }),
          await sqlite.findOne({ certificationId: id })
        );
        assertParity(
          "by kind",
          await mongo.find({ kind: "guest" }, { sort: { _id: 1 } }),
          await sqlite.find({ kind: "guest" }, { sort: { _id: 1 } })
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "create and delete agree",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const comparable = (doc) => ({
          certificationId: doc.certificationId,
          certificateNumber: doc.certificateNumber,
          kind: doc.kind,
          data: doc.data,
          status: doc.status,
        });

        const fromMongo = await mongo.create(snapshot);
        const fromSqlite = await sqlite.create(snapshot);
        assertParity("created", comparable(fromMongo), comparable(fromSqlite));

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
