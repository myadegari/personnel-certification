// One generic repository, two implementations, for every model whose call
// sites only need Tier 1 CRUD (docs §4). Model-specific query shapes — the
// aggregation translations — stay as named methods in the model's own file.
//
//   const courses = defineRepository({ model: Course, table: "courses" });
//   export const coursesRepository = courses.current;
//   export const mongoCourses = courses.mongo;   // parity tests bind their own model
//   export const sqliteCourses = courses.sqlite;
//
// Both implementations return the same shape: `_id` as a hex string, Dates as
// Dates, JSON columns as objects, every documented column present.

import dbConnect from "@/lib/dbConnect";
import { backendFor } from "./repositories/registry";
import { getSqlite } from "./sqlite-client";
import { newId, isValidId } from "./ids";
import { translateSqliteError } from "./errors";
import { all as dbAll, get as dbGet, run as dbRun } from "./exec";
import { describeModel, mapRow, mapMongoDoc, encodeValue } from "./model-schema";
import { compileFilter, compileSort, compilePatch, parseSelect } from "./query";

/** mongoose's ValidationError shape, so routes can keep mapping it to a 400. */
function validationError(errors) {
  const error = new Error(Object.values(errors)[0]?.message ?? "Validation failed");
  error.name = "ValidationError";
  error.errors = errors;
  return error;
}

/** `exists("24hex")` is the shape the Deputy repository established. */
function isIdLike(value) {
  return typeof value === "string" || (value && typeof value === "object" && !Array.isArray(value) && value._id && Object.keys(value).length === 1);
}

function validate(spec, doc) {
  const errors = {};

  for (const column of spec.list()) {
    const value = doc[column.field];

    if (column.required && (value === undefined || value === null || value === "")) {
      errors[column.field] = {
        message: `${spec.name}.${column.field} is required`,
        path: column.field,
      };
      continue;
    }

    if (column.enum && value !== undefined && value !== null && !column.enum.includes(value)) {
      errors[column.field] = {
        message: `${value} is not a valid enum value for ${spec.name}.${column.field}`,
        path: column.field,
      };
    }
  }

  if (Object.keys(errors).length > 0) throw validationError(errors);
}

/**
 * @param {object} spec from describeModel()
 * @param {import("mongoose").Model} model
 */
export function mongoRepository(spec, model) {
  const selectOf = (options) => parseSelect(spec, options?.select);
  const map = (doc, options) => mapMongoDoc(spec, doc, selectOf(options));

  const applyOptions = (query, options = {}) => {
    if (options.sort) query = query.sort(options.sort);
    if (options.skip) query = query.skip(options.skip);
    if (options.limit) query = query.limit(options.limit);
    return query;
  };

  return {
    backend: "mongodb",

    async find(filter = {}, options = {}) {
      const select = options.select ?? undefined;
      const docs = await applyOptions(model.find(filter, select), options).lean();
      return docs.map((doc) => map(doc, options));
    },

    async findOne(filter = {}, options = {}) {
      const select = options.select ?? undefined;
      const doc = await applyOptions(model.findOne(filter, select), options).lean();
      return doc ? map(doc, options) : null;
    },

    async findById(id, options = {}) {
      if (!isValidId(String(id))) return null;
      return this.findOne({ _id: String(id) }, options);
    },

    async findByIds(ids = [], options = {}) {
      const unique = [...new Set(ids.map(String).filter(isValidId))];
      if (unique.length === 0) return new Map();
      const docs = await this.find({ _id: { $in: unique } }, options);
      return new Map(docs.map((doc) => [doc._id, doc]));
    },

    async count(filter = {}) {
      return model.countDocuments(filter);
    },

    /** Accepts a filter or, like the Deputy repository, a bare id. */
    async exists(filterOrId = {}) {
      const filter = isIdLike(filterOrId) ? { _id: String(filterOrId) } : filterOrId;
      return Boolean(await model.exists(filter));
    },

    async create(doc) {
      const created = await model.create(doc);
      return map(created.toObject());
    },

    async createMany(docs = []) {
      if (docs.length === 0) return [];
      const created = await model.insertMany(docs, { ordered: true });
      return created.map((doc) => map(doc.toObject()));
    },

    async updateById(id, patch, options = { runValidators: true }) {
      if (!isValidId(String(id))) return null;
      const updated = await model.findByIdAndUpdate(String(id), patch, {
        new: true,
        ...options,
      });
      return updated ? map(updated.toObject()) : null;
    },

    async findOneAndUpdate(filter, patch, options = { new: true, runValidators: true }) {
      const updated = await model.findOneAndUpdate(filter, patch, options);
      return updated ? map(updated.toObject?.() ?? updated) : null;
    },

    async updateOne(filter, patch, options = {}) {
      const result = await model.updateOne(filter, patch, options);
      return {
        matchedCount: result.matchedCount ?? result.n ?? 0,
        modifiedCount: result.modifiedCount ?? result.nModified ?? 0,
      };
    },

    async updateMany(filter, patch, options = {}) {
      const result = await model.updateMany(filter, patch, options);
      return result.modifiedCount ?? result.nModified ?? 0;
    },

    async deleteById(id) {
      if (!isValidId(String(id))) return null;
      const deleted = await model.findByIdAndDelete(String(id));
      return deleted ? map(deleted.toObject()) : null;
    },

    async deleteMany(filter = {}) {
      const result = await model.deleteMany(filter);
      return result.deletedCount ?? 0;
    },
  };
}

/**
 * @param {object} spec from describeModel()
 * @param {import("bun:sqlite").Database} db
 */
export function sqliteRepository(spec, db) {
  const table = `"${spec.table}"`;
  const columns = spec.list();
  const selectOf = (options) => parseSelect(spec, options?.select);
  const map = (row, options) => mapRow(spec, row, selectOf(options));

  const orderOf = (options) => compileSort(spec, options?.sort);
  const limitOf = (options) =>
    `${options?.limit ? ` LIMIT ${Number(options.limit)}` : ""}${
      options?.offset ?? options?.skip ? ` OFFSET ${Number(options.offset ?? options.skip)}` : ""
    }`;

  const selectSql = (filter, options) => {
    const { sql, params } = compileFilter(spec, filter);
    return {
      sql: `SELECT * FROM ${table} WHERE ${sql}${orderOf(options)}${limitOf(options)}`,
      params,
    };
  };

  const now = () => Date.now();

  const withTimestamps = (doc, { creating }) => {
    const time = now();
    const out = { ...doc };
    if (creating) {
      if ("createdAt" in spec.columns && out.createdAt == null) out.createdAt = new Date(time);
      if ("updatedAt" in spec.columns && out.updatedAt == null) out.updatedAt = new Date(time);
    } else if ("updatedAt" in spec.columns) {
      out.updatedAt = new Date(time);
    }
    return out;
  };

  const insertRow = async (doc) => {
    const record = { ...doc };
    const id = record._id ? String(record._id) : newId();

    const values = { id };
    for (const column of columns) {
      let value = record[column.field];
      if (value === undefined) value = column.defaultValue?.();
      if (value === undefined) value = null;
      values[column.column] = encodeValue(column.kind, value);
    }

    try {
      await dbRun(
        db,
        `INSERT INTO ${table} (${["id", ...columns.map((c) => `"${c.column}"`)].join(", ")})
         VALUES (${["?", ...columns.map(() => "?")].join(", ")})`,
        id,
        ...columns.map((column) => values[column.column])
      );
    } catch (error) {
      throw translateSqliteError(error, values);
    }

    return id;
  };

  return {
    backend: "sqlite",

    async find(filter = {}, options = {}) {
      const { sql, params } = selectSql(filter, options);
      const rows = await dbAll(db, sql, ...params);
      return rows.map((row) => map(row, options));
    },

    async findOne(filter = {}, options = {}) {
      const { sql, params } = selectSql(filter, { ...options, limit: 1 });
      const row = await dbGet(db, sql, ...params);
      return row ? map(row, options) : null;
    },

    async findById(id, options = {}) {
      if (!isValidId(String(id))) return null;
      return this.findOne({ _id: String(id) }, options);
    },

    async findByIds(ids = [], options = {}) {
      const unique = [...new Set(ids.map(String).filter(isValidId))];
      if (unique.length === 0) return new Map();
      return this.findByIdList(unique, options);
    },

    async findByIdList(unique, options = {}) {
      const placeholders = unique.map(() => "?").join(", ");
      const rows = await dbAll(
        db,
        `SELECT * FROM ${table} WHERE "id" IN (${placeholders})`,
        ...unique
      );
      return new Map(rows.map((row) => [row.id, map(row, options)]));
    },

    async count(filter = {}) {
      const { sql, params } = compileFilter(spec, filter);
      const row = await dbGet(db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${sql}`, ...params);
      return Number(row.n);
    },

    /** Accepts a filter or, like the Deputy repository, a bare id. */
    async exists(filterOrId = {}) {
      const filter = isIdLike(filterOrId) ? { _id: String(filterOrId) } : filterOrId;
      const { sql, params } = compileFilter(spec, filter);
      const row = await dbGet(db, `SELECT 1 AS one FROM ${table} WHERE ${sql} LIMIT 1`, ...params);
      return Boolean(row);
    },

    async create(doc) {
      const record = withTimestamps(doc, { creating: true });
      validate(spec, record);
      const id = await insertRow(record);
      return map(await dbGet(db, `SELECT * FROM ${table} WHERE id = ?`, id));
    },

    async createMany(docs = []) {
      // `this.create` is async, so the map alone yields promises; await them or
      // callers receive rows they cannot read fields from (the seed scripts do).
      return Promise.all(docs.map((doc) => this.create(doc)));
    },

    async updateById(id, patch, options = {}) {
      if (!isValidId(String(id))) return null;
      const updated = await this.applyUpdate({ _id: String(id) }, patch);
      return updated.rows.length === 0 ? null : map(updated.rows[0]);
    },

    async findOneAndUpdate(filter, patch, options = { new: true }) {
      const updated = await this.applyUpdate(filter, patch);
      if (updated.rows.length > 0) return map(updated.rows[0]);
      if (!options.upsert) return null;

      // Upsert: INSERT the filter's equality fields plus the $set values, the
      // shape mongoose uses for a race-free "create or replace the snapshot".
      const seeded = {};
      for (const [field, value] of Object.entries(filter ?? {})) {
        if (field.startsWith("$") || value === null || typeof value === "object") continue;
        seeded[field] = value;
      }
      const set = patch?.$set ?? patch ?? {};
      return this.create({ ...seeded, ...set });
    },

    async updateOne(filter, patch) {
      const updated = await this.applyUpdate(filter, patch);
      return { matchedCount: updated.rows.length, modifiedCount: updated.rows.length };
    },

    async updateMany(filter, patch) {
      return (await this.applyUpdate(filter, patch)).rows.length;
    },

    /** Shared UPDATE ... WHERE ... RETURNING * used by every write method. */
    async applyUpdate(filter, patch) {
      const { sets, incs } = compilePatch(spec, patch);
      const { sql, params } = compileFilter(spec, filter);
      const assignments = [
        // A nested write (e.g. `metadata.courseStatus`) patches one key of the
        // JSON column; replacing the whole column would drop the other keys.
        ...sets.map(([column, , meta]) =>
          meta?.nested
            ? `"${column}" = json_set(COALESCE("${column}", '{}'), '$.${meta.nested}', ?)`
            : `"${column}" = ?`
        ),
        ...incs.map(([column]) => `"${column}" = "${column}" + ?`),
      ];

      if ("updatedAt" in spec.columns && !sets.some(([column]) => column === "updatedAt")) {
        assignments.push(`"updatedAt" = ?`);
      }

      const updateParams = [
        ...sets.map(([, value]) => value),
        ...incs.map(([, amount]) => amount),
      ];
      if ("updatedAt" in spec.columns && !sets.some(([column]) => column === "updatedAt")) {
        updateParams.push(now());
      }

      if (assignments.length === 0) throw new Error(`[db] ${spec.name}: empty update`);

      try {
        const rows = await dbAll(
          db,
          `UPDATE ${table} SET ${assignments.join(", ")} WHERE ${sql} RETURNING *`,
          ...updateParams,
          ...params
        );
        return { rows };
      } catch (error) {
        throw translateSqliteError(error, Object.fromEntries(sets.map(([c, v]) => [c, v])));
      }
    },

    async deleteById(id) {
      if (!isValidId(String(id))) return null;
      const row = await dbGet(db, `SELECT * FROM ${table} WHERE id = ?`, String(id));
      if (!row) return null;
      await dbRun(db, `DELETE FROM ${table} WHERE id = ?`, String(id));
      return map(row);
    },

    async deleteMany(filter = {}) {
      const { sql, params } = compileFilter(spec, filter);
      const info = await dbRun(db, `DELETE FROM ${table} WHERE ${sql}`, ...params);
      return Number(info.changes ?? 0);
    },
  };
}

/**
 * Bundles both implementations plus the one the app should use, chosen per
 * request from SQLITE_MODELS (docs §5).
 *
 * @param {{ model: import("mongoose").Model, table: string }} options
 */
export function defineRepository({ model, table }) {
  // Derived lazily, not at import time: bun's mock.module is process-global, so
  // a test that mocks a model makes every later import see the mock. Reading
  // the schema only on first use keeps such a mock from breaking unrelated
  // modules (and keeps route bundles from deriving schemas they never query).
  let spec = null;
  const getSpec = () => {
    if (!spec) spec = describeModel(model, table);
    return spec;
  };

  return {
    get spec() {
      return getSpec();
    },
    get name() {
      return model.modelName;
    },
    table,

    mongo: (boundModel = model) => mongoRepository(getSpec(), boundModel),
    sqlite: (db) => sqliteRepository(getSpec(), db),

    /** The implementation for the configured backend. */
    async current() {
      if (backendFor(getSpec().name) === "sqlite") {
        return sqliteRepository(getSpec(), await getSqlite());
      }
      await dbConnect();
      return mongoRepository(getSpec(), model);
    },
  };
}
