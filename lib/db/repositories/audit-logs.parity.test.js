import { describe, test, expect } from "bun:test";

import AuditLog from "@/models/AuditLog";
import { mongoAuditLogs, sqliteAuditLogs, purgeOlderThan } from "@/lib/db/repositories/audit-logs";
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

const entry = {
  actorId: "a".repeat(24),
  actorName: "مدیر سامانه",
  actorRole: "ADMIN",
  action: "COURSE_CREATE",
  resourceType: "COURSE",
  resourceId: "d".repeat(24),
  metadata: { courseName: "دوره" },
  ip: "127.0.0.1",
  userAgent: "bun",
};

async function freshSqlite() {
  const db = await openSqlite(":memory:");
  runMigrations(db);
  return db;
}

async function withParityRepositories(callback) {
  await withBothBackends(async ({ sqlite }) => {
    await withParityMongoModel("AuditLog", AuditLog.schema, (model) =>
      callback({ mongo: mongoAuditLogs(model), sqlite: sqliteAuditLogs(sqlite) })
    );
  });
}

describe("sqlite audit logs (no Mongo needed)", () => {
  test("keeps metadata as JSON and pages newest-first", async () => {
    const db = await freshSqlite();
    const repository = sqliteAuditLogs(db);

    const older = await repository.create({ ...entry, action: "LOGIN" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await repository.create({ ...entry, action: "LOGOUT" });

    const rows = await repository.find({}, { sort: { createdAt: -1 }, limit: 2 });

    expect(rows).toHaveLength(2);
    expect(rows[1].metadata).toEqual({ courseName: "دوره" });
    expect(older).not.toBeNull();
    db.close?.();
  });

  test("purgeOlderThan deletes only expired entries", async () => {
    const db = await freshSqlite();
    const repository = sqliteAuditLogs(db);

    await repository.create({ ...entry, action: "OLD" });
    // Rewrite createdAt to 100 days ago, past the 90-day retention window.
    db.prepare('UPDATE "auditlogs" SET "createdAt" = ? WHERE "action" = ?').run(
      Date.now() - 100 * 24 * 3600 * 1000,
      "OLD"
    );
    await repository.create({ ...entry, action: "NEW" });

    const removed = await purgeOlderThan(90, repository);

    expect(removed).toBe(1);
    expect((await repository.find({})).map((row) => row.action)).toEqual(["NEW"]);
    db.close?.();
  });
});

describe("audit log parity", () => {
  test.skipIf(Boolean(skipReason))(
    "newest-first page and action filter agree",
    async () => {
      const fixture = loadFixture();
      const action = fixture.collections.auditlogs[0].action;

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("count", await mongo.count(), await sqlite.count());
        assertParity(
          "page 1",
          await mongo.find({}, { sort: { createdAt: -1, _id: 1 }, limit: 5 }),
          await sqlite.find({}, { sort: { createdAt: -1, _id: 1 }, limit: 5 })
        );
        assertParity(
          "by action",
          await mongo.find({ action }, { sort: { _id: 1 } }),
          await sqlite.find({ action }, { sort: { _id: 1 } })
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "create agrees, including the metadata object",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const comparable = (doc) => ({
          action: doc.action,
          actorName: doc.actorName,
          resourceType: doc.resourceType,
          metadata: doc.metadata,
          ip: doc.ip,
        });

        assertParity(
          "created",
          comparable(await mongo.create(entry)),
          comparable(await sqlite.create(entry))
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "purgeOlderThan removes the same rows from both stores",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        // 101 days: strictly older than the window, so both stores agree even
        // though the purge computes its own cutoff a few ms later. createdAt is
        // seeded at create time because mongoose owns timestamp fields in
        // updates (it drops them from the $set).
        const cutoff = new Date(Date.now() - 101 * 24 * 3600 * 1000);
        await mongo.create({ ...entry, action: "OLD", createdAt: cutoff });
        await sqlite.create({ ...entry, action: "OLD", createdAt: cutoff });

        assertParity(
          "purged",
          await purgeOlderThan(90, mongo),
          await purgeOlderThan(90, sqlite)
        );
        assertParity("remaining", await mongo.count(), await sqlite.count());
      });
    },
    TIMEOUT_MS
  );
});
