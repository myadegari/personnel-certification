// Deputy repository — organizing units. Read by almost every screen (courses,
// users, certificate numbering), written only by the admin deputies screen.
//
// `asDeputy()` exists because a lot of existing code (and the client) expects a
// populated deputy shaped like a mongoose document (`_id`, not `id`). Keeping
// that shape here means the hydration refactor did not have to touch consumers.

import dbConnect from "@/lib/dbConnect";
import Deputy from "@/models/Deputy";
import { newId, isValidId } from "@/lib/db/ids";
import { translateSqliteError } from "@/lib/db/errors";
import { backendFor } from "./registry";
import { getSqlite } from "@/lib/db/sqlite-client";

/** Repository row -> mongoose-document-like shape used by callers and the UI. */
export function asDeputy(row) {
  if (!row) return null;
  return {
    _id: row.id,
    name: row.name,
    number: row.number ?? null,
    units: row.units ?? [],
    createdAt: row.createdAt ?? null,
    updatedAt: row.updatedAt ?? null,
  };
}

function fromMongoDoc(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    name: doc.name,
    number: doc.number ?? null,
    units: doc.units ?? [],
    createdAt: doc.createdAt ? new Date(doc.createdAt).getTime() : null,
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).getTime() : null,
  };
}

function fromSqliteRow(row) {
  if (!row) return null;
  let units = [];
  try {
    units = row.units ? JSON.parse(row.units) : [];
  } catch {
    units = [];
  }
  return {
    id: row.id,
    name: row.name,
    number: row.number ?? null,
    units,
    createdAt: row.createdAt ?? null,
    updatedAt: row.updatedAt ?? null,
  };
}

/** Same shape as mongoose's ValidationError, so routes can map it to a 400. */
function validationError(field, message) {
  const error = new Error(message);
  error.name = "ValidationError";
  error.errors = { [field]: { message } };
  return error;
}

/**
 * Mongo implementation.
 * @param {import("mongoose").Model} [model]
 */
export function mongoDeputies(model = Deputy) {
  return {
    async list({ sort = { number: 1 } } = {}) {
      const docs = await model.find({}).sort(sort).lean();
      return docs.map(fromMongoDoc);
    },

    async findById(id) {
      if (!isValidId(id)) return null;
      return fromMongoDoc(await model.findById(id).lean());
    },

    async findByIds(ids) {
      const unique = [...new Set(ids.map(String).filter(isValidId))];
      if (unique.length === 0) return new Map();
      const docs = await model.find({ _id: { $in: unique } }).lean();
      return new Map(docs.map((doc) => [String(doc._id), fromMongoDoc(doc)]));
    },

    async exists(id) {
      if (!isValidId(id)) return false;
      return Boolean(await model.exists({ _id: id }));
    },

    async maxNumber() {
      const last = await model.findOne().sort({ number: -1 }).lean();
      return last?.number ?? 0;
    },

    async create({ name, number, units = [] }) {
      const doc = await model.create({ name, units, number });
      return fromMongoDoc(doc.toObject());
    },

    async updateById(id, patch) {
      if (!isValidId(id)) return null;
      const updated = await model.findByIdAndUpdate(id, patch, {
        new: true,
        runValidators: true,
      });
      return fromMongoDoc(updated ? updated.toObject() : null);
    },

    async deleteById(id) {
      if (!isValidId(id)) return null;
      const deleted = await model.findByIdAndDelete(id);
      return fromMongoDoc(deleted ? deleted.toObject() : null);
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
 * SQLite implementation. `units` lives as JSON text; `number` is protected by a
 * unique index, which is translated into mongoose's E11000 shape.
 * @param {import("bun:sqlite").Database} db
 */
export function sqliteDeputies(db) {
  const selectById = () => db.prepare('SELECT * FROM "deputies" WHERE id = ?');

  return {
    async list({ sort = { number: 1 } } = {}) {
      // Only the shapes the app actually asks for; keeps the SQL literal.
      const descending = Number(sort?.number) === -1;
      const rows = db
        .prepare(`SELECT * FROM "deputies" ORDER BY "number" ${descending ? "DESC" : "ASC"}`)
        .all();
      return rows.map(fromSqliteRow);
    },

    async findById(id) {
      if (!isValidId(id)) return null;
      return fromSqliteRow(selectById().get(String(id)));
    },

    async findByIds(ids) {
      const unique = [...new Set(ids.map(String).filter(isValidId))];
      if (unique.length === 0) return new Map();
      const placeholders = unique.map(() => "?").join(", ");
      const rows = db
        .prepare(`SELECT * FROM "deputies" WHERE id IN (${placeholders})`)
        .all(...unique);
      return new Map(rows.map((row) => [row.id, fromSqliteRow(row)]));
    },

    async exists(id) {
      if (!isValidId(id)) return false;
      return Boolean(selectById().get(String(id)));
    },

    async maxNumber() {
      const row = db.prepare('SELECT MAX("number") AS n FROM "deputies"').get();
      return row?.n ?? 0;
    },

    async create({ name, number, units = [] }) {
      if (!name || !String(name).trim()) throw validationError("name", "نام معاونت الزامی است.");

      const id = newId();
      const timestamp = Date.now();
      try {
        db.prepare(
          'INSERT INTO "deputies" (id, name, number, units, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(id, String(name).trim(), number ?? null, JSON.stringify(units ?? []), timestamp, timestamp);
      } catch (error) {
        throw translateSqliteError(error, { name, number });
      }

      return fromSqliteRow(selectById().get(id));
    },

    async updateById(id, patch) {
      if (!isValidId(id)) return null;
      const current = selectById().get(String(id));
      if (!current) return null;

      if ("name" in patch && (!patch.name || !String(patch.name).trim())) {
        throw validationError("name", "نام معاونت الزامی است.");
      }

      const next = {
        name: "name" in patch ? String(patch.name).trim() : current.name,
        number: "number" in patch ? (patch.number ?? null) : current.number,
        units: "units" in patch ? JSON.stringify(patch.units ?? []) : current.units,
      };

      try {
        db.prepare(
          'UPDATE "deputies" SET name = ?, number = ?, units = ?, updatedAt = ? WHERE id = ?'
        ).run(next.name, next.number, next.units, Date.now(), String(id));
      } catch (error) {
        throw translateSqliteError(error, next);
      }

      return fromSqliteRow(selectById().get(String(id)));
    },

    async deleteById(id) {
      if (!isValidId(id)) return null;
      const current = selectById().get(String(id));
      if (!current) return null;
      db.prepare('DELETE FROM "deputies" WHERE id = ?').run(String(id));
      return fromSqliteRow(current);
    },

    async count() {
      return Number(db.prepare('SELECT COUNT(*) AS n FROM "deputies"').get().n);
    },

    async clear() {
      const info = db.prepare('DELETE FROM "deputies"').run();
      return Number(info.changes ?? 0);
    },
  };
}

/** The repository the application should use. */
export async function deputiesRepository() {
  if (backendFor("Deputy") === "sqlite") {
    return sqliteDeputies(await getSqlite());
  }
  await dbConnect();
  return mongoDeputies();
}
