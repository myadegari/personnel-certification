import { describe, test, expect } from "bun:test";

import File from "@/models/File";
import { mongoFiles, sqliteFiles } from "@/lib/db/repositories/files";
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

const baseFile = {
  userId: "a".repeat(24),
  bucket: "media",
  objectName: "media/one.png",
  originalName: "one.png",
  mimeType: "image/png",
  size: 1024,
  presignedUrl: "http://localhost/one.png",
  expiresAt: new Date(Date.now() + 86_400_000),
};

async function freshSqlite() {
  const db = await openSqlite(":memory:");
  runMigrations(db);
  return db;
}

async function withParityRepositories(callback) {
  await withBothBackends(async ({ sqlite }) => {
    await withParityMongoModel("File", File.schema, (model) =>
      callback({ mongo: mongoFiles(model), sqlite: sqliteFiles(sqlite) })
    );
  });
}

const comparable = (doc) => ({
  bucket: doc.bucket,
  objectName: doc.objectName,
  size: doc.size,
  metadata: doc.metadata,
  title: doc.title,
});

describe("sqlite files (no Mongo needed)", () => {
  test("stores metadata as JSON and filters its nested job id", async () => {
    const db = await freshSqlite();
    const repository = sqliteFiles(db);

    const created = await repository.create({
      ...baseFile,
      bucket: "certificate",
      metadata: { job_id: "job-1", type: "certificate" },
    });

    expect(created.metadata).toEqual({ job_id: "job-1", type: "certificate" });
    // The public verify endpoint resolves files by exactly this path.
    expect(await repository.count({ "metadata.job_id": "job-1", bucket: "certificate" })).toBe(1);
    expect(await repository.count({ "metadata.job_id": "nope" })).toBe(0);
    db.close?.();
  });

  test("applies the uploadedAt default and keeps Dates as Dates", async () => {
    const db = await freshSqlite();
    const repository = sqliteFiles(db);

    const created = await repository.create(baseFile);

    expect(created.uploadedAt instanceof Date).toBe(true);
    expect(created.expiresAt instanceof Date).toBe(true);
    expect(created.title).toBe("");
    expect(created.metadata).toEqual({});
    db.close?.();
  });

  test("rejects an invalid bucket with a ValidationError", async () => {
    const db = await freshSqlite();
    const repository = sqliteFiles(db);

    const error = await repository.create({ ...baseFile, bucket: "nope" }).catch((e) => e);

    expect(error.name).toBe("ValidationError");
    expect(Object.keys(error.errors)).toEqual(["bucket"]);
    db.close?.();
  });
});

describe("files parity", () => {
  test.skipIf(Boolean(skipReason))(
    "list, bucket filter and nested metadata filter agree",
    async () => {
      const fixture = loadFixture();
      const jobWrite = fixture.collections.files.find((f) => f.metadata?.job_id);

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("count", await mongo.count(), await sqlite.count());
        assertParity(
          "by bucket",
          await mongo.find({ bucket: "certificate" }, { sort: { _id: 1 } }),
          await sqlite.find({ bucket: "certificate" }, { sort: { _id: 1 } })
        );

        if (jobWrite) {
          assertParity(
            "by metadata.job_id",
            await mongo.find({ "metadata.job_id": jobWrite.metadata.job_id }),
            await sqlite.find({ "metadata.job_id": jobWrite.metadata.job_id })
          );
        }
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "create / update / delete agree",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const fromMongo = await mongo.create({ ...baseFile });
        const fromSqlite = await sqlite.create({ ...baseFile });

        assertParity("created", comparable(fromMongo), comparable(fromSqlite));

        assertParity(
          "updated",
          comparable(await mongo.updateById(fromMongo._id, { title: "عنوان" })),
          comparable(await sqlite.updateById(fromSqlite._id, { title: "عنوان" }))
        );

        assertParity(
          "deleted",
          comparable(await mongo.deleteById(fromMongo._id)),
          comparable(await sqlite.deleteById(fromSqlite._id))
        );
        assertParity("count", await mongo.count(), await sqlite.count());
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "findOne by objectName agrees (the upload upsert path)",
    async () => {
      const fixture = loadFixture();
      const name = fixture.collections.files[0].objectName;

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity(
          "objectName",
          await mongo.findOne({ objectName: name }),
          await sqlite.findOne({ objectName: name })
        );
      });
    },
    TIMEOUT_MS
  );
});
