// IndicatorUsage repository — the issue ledger: which counter number went to
// which certificate. Write-heavy and append-only; the only reads in the app are
// "what number did this enrollment get", so the surface stays small.
//
// Both implementations must reject the same duplicates:
//   {indicator, number} unique  — never two certificates with one number
//   {enrollment} unique, sparse — one certificate per enrollment, but any
//                                 number of guest certificates (enrollment NULL)

import dbConnect from "@/lib/dbConnect";
import IndicatorUsage from "@/models/IndicatorUsage";
import { newId } from "@/lib/db/ids";
import { translateSqliteError } from "@/lib/db/errors";
import { backendFor } from "./registry";
import { getSqlite } from "@/lib/db/sqlite-client";

/** ObjectId | 24-hex string -> 24-hex string (undefined stays undefined) */
function idOf(value) {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "object" && typeof value.toHexString === "function") {
    return value.toHexString().toLowerCase();
  }
  return String(value);
}

function toRow(usage) {
  return {
    indicator: idOf(usage.indicator),
    number: Number(usage.number),
    // Deliberately undefined rather than null when absent: mongoose's sparse
    // unique index on `enrollment` only skips *missing* fields, so writing an
    // explicit null would make the second guest certificate collide (E11000).
    enrollment: idOf(usage.enrollment),
    guestCertificate: idOf(usage.guestCertificate),
    fullCertificateId: usage.fullCertificateId,
  };
}

function fromMongoDoc(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    indicator: idOf(doc.indicator) ?? null,
    number: Number(doc.number),
    // Reads normalise absence to null (both stores then compare equal); writes
    // use undefined instead, so the sparse index keeps skipping the field.
    enrollment: idOf(doc.enrollment) ?? null,
    guestCertificate: idOf(doc.guestCertificate) ?? null,
    fullCertificateId: doc.fullCertificateId,
    createdAt: doc.createdAt ? new Date(doc.createdAt).getTime() : null,
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).getTime() : null,
  };
}

function fromSqliteRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    indicator: row.indicator,
    number: Number(row.number),
    enrollment: row.enrollment ?? null,
    guestCertificate: row.guestCertificate ?? null,
    fullCertificateId: row.fullCertificateId,
    createdAt: row.createdAt ?? null,
    updatedAt: row.updatedAt ?? null,
  };
}

/**
 * Mongo implementation.
 * @param {import("mongoose").Model} [model]
 */
export function mongoIndicatorUsages(model = IndicatorUsage) {
  return {
    async create(usage) {
      const row = toRow(usage);
      // Mongoose casts the 24-hex ref strings to ObjectIds, and the unique
      // indexes raise E11000 exactly like SQLite's constraint does.
      const doc = await model.create(row);
      return fromMongoDoc(doc.toObject());
    },

    async findById(id) {
      return fromMongoDoc(await model.findById(id).lean());
    },

    async findByEnrollment(enrollmentId) {
      return fromMongoDoc(await model.findOne({ enrollment: enrollmentId }).lean());
    },

    async count() {
      return model.countDocuments({});
    },

    async clear() {
      const result = await model.deleteMany({});
      return result.deletedCount ?? 0;
    },
  };
}

/**
 * SQLite implementation.
 * @param {import("bun:sqlite").Database} db
 */
export function sqliteIndicatorUsages(db) {
  return {
    async create(usage) {
      const row = toRow(usage);
      const timestamp = Date.now();
      const id = newId();

      try {
        db.prepare(
          `INSERT INTO "indicatorusages"
             (id, indicator, number, enrollment, guestCertificate, fullCertificateId, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          row.indicator,
          row.number,
          // SQLite stores absence as NULL; its partial index excludes NULLs, the
          // same way mongoose's sparse index skips missing fields.
          row.enrollment ?? null,
          row.guestCertificate ?? null,
          row.fullCertificateId,
          timestamp,
          timestamp
        );
      } catch (error) {
        // Duplicates must look like mongoose's E11000 to callers.
        throw translateSqliteError(error, row);
      }

      return fromSqliteRow(
        db.prepare('SELECT * FROM "indicatorusages" WHERE id = ?').get(id)
      );
    },

    async findById(id) {
      return fromSqliteRow(
        db.prepare('SELECT * FROM "indicatorusages" WHERE id = ?').get(id)
      );
    },

    async findByEnrollment(enrollmentId) {
      return fromSqliteRow(
        db
          .prepare('SELECT * FROM "indicatorusages" WHERE enrollment = ? LIMIT 1')
          .get(idOf(enrollmentId))
      );
    },

    async count() {
      return Number(
        db.prepare('SELECT COUNT(*) AS n FROM "indicatorusages"').get().n
      );
    },

    async clear() {
      const info = db.prepare('DELETE FROM "indicatorusages"').run();
      return Number(info.changes ?? 0);
    },
  };
}

/** The repository the application should use. */
export async function indicatorUsagesRepository() {
  if (backendFor("IndicatorUsage") === "sqlite") {
    return sqliteIndicatorUsages(await getSqlite());
  }
  await dbConnect();
  return mongoIndicatorUsages();
}
