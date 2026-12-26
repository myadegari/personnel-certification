// Indicator repository — the first model cut over to SQLite.
//
// Two operations carry the whole contract (both were written for concurrency):
//
//   reserveNext(pattern)  atomic increment-or-create; returns the reserved row
//   release(pattern, n)   compare-and-set decrement, only while `n` is still the
//                         highest reservation (otherwise it is a permanent gap)
//
// Both implementations must keep those semantics, and indicators.parity.test.js
// proves they agree by running the same operations against the same fixture.

import dbConnect from "@/lib/dbConnect";
import Indicator from "@/models/Indicator";
import { newId } from "@/lib/db/ids";
import { all as dbAll, get as dbGet, run as dbRun } from "@/lib/db/exec";
import { backendFor } from "./registry";
import { getSqlite } from "@/lib/db/sqlite-client";

/** @typedef {{ id: string, pattern: string, lastNumber: number, createdAt?: number|null, updatedAt?: number|null }} IndicatorRow */

function fromMongoDoc(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    pattern: doc.pattern,
    lastNumber: Number(doc.lastNumber),
    createdAt: doc.createdAt ? new Date(doc.createdAt).getTime() : null,
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).getTime() : null,
  };
}

function fromSqliteRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    pattern: row.pattern,
    lastNumber: Number(row.lastNumber),
    createdAt: row.createdAt ?? null,
    updatedAt: row.updatedAt ?? null,
  };
}

/**
 * Mongo implementation. The increment is a single atomic `findOneAndUpdate`, so
 * concurrent issuers never see the same number. The create() branch covers the
 * first reservation for a pattern; if two of those race, one hits the unique
 * index on `pattern` (E11000) and retries the increment.
 * @param {import("mongoose").Model} [model]
 */
export function mongoIndicators(model = Indicator) {
  return {
    async reserveNext(pattern) {
      const incremented = await model
        .findOneAndUpdate({ pattern }, { $inc: { lastNumber: 1 } }, { new: true })
        .lean();
      if (incremented) return fromMongoDoc(incremented);

      try {
        const created = await model.create({ pattern, lastNumber: 1 });
        return fromMongoDoc(created.toObject());
      } catch (error) {
        if (error?.code !== 11000) throw error;
        const raced = await model
          .findOneAndUpdate({ pattern }, { $inc: { lastNumber: 1 } }, { new: true })
          .lean();
        if (raced) return fromMongoDoc(raced);
        throw error;
      }
    },

    async release(pattern, number) {
      const result = await model.updateOne(
        { pattern, lastNumber: number },
        { $inc: { lastNumber: -1 } }
      );
      return (result.modifiedCount ?? result.nModified ?? 0) > 0;
    },

    async findByPattern(pattern) {
      return fromMongoDoc(await model.findOne({ pattern }).lean());
    },

    async clear() {
      const result = await model.deleteMany({});
      return result.deletedCount ?? 0;
    },
  };
}

/**
 * SQLite implementation (works on both the synchronous driver and the async
 * libSQL/Turso handle). reserveNext is one atomic statement — INSERT ... ON
 * CONFLICT DO UPDATE ... RETURNING — so it needs no interactive transaction
 * and behaves the same locally and on Turso.
 * @param {object} db
 */
export function sqliteIndicators(db) {
  return {
    async reserveNext(pattern) {
      const timestamp = Date.now();
      const row = await dbGet(
        db,
        `INSERT INTO "indicators" (id, pattern, lastNumber, createdAt, updatedAt)
         VALUES (?, ?, 1, ?, ?)
         ON CONFLICT("pattern") DO UPDATE SET
           "lastNumber" = "indicators"."lastNumber" + 1,
           "updatedAt" = excluded."updatedAt"
         RETURNING *`,
        newId(),
        pattern,
        timestamp,
        timestamp
      );
      return fromSqliteRow(row);
    },

    async release(pattern, number) {
      const info = await dbRun(
        db,
        'UPDATE "indicators" SET lastNumber = lastNumber - 1, updatedAt = ? WHERE pattern = ? AND lastNumber = ?',
        Date.now(),
        pattern,
        number
      );
      return Number(info.changes ?? 0) > 0;
    },

    async findByPattern(pattern) {
      return fromSqliteRow(
        await dbGet(db, 'SELECT * FROM "indicators" WHERE pattern = ?', pattern)
      );
    },

    async clear() {
      const info = await dbRun(db, 'DELETE FROM "indicators"');
      return Number(info.changes ?? 0);
    },
  };
}

/**
 * The repository the application should use: SQLite when the model is listed in
 * SQLITE_MODELS (or Turso is configured), Mongo otherwise.
 */
export async function indicatorsRepository() {
  if (backendFor("Indicator") === "sqlite") {
    return sqliteIndicators(await getSqlite());
  }
  await dbConnect();
  return mongoIndicators();
}
