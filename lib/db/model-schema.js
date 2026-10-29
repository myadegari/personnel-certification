// Describes a mongoose model as SQLite columns, once, so the seven remaining
// repositories do not each re-declare their schema by hand.
//
// The mongoose schema stays the single source of truth (§13 of the migration
// doc). The SQL files own indexes and constraints; this module owns *encoding*:
// which fields are text, numbers, dates, booleans, JSON or refs, and what a new
// document's defaults are.
//
//   const spec = describeModel(Course, "courses");
//   spec.columns["organizingUnits"].kind === "json";

import mongoose from "mongoose";

const { ObjectId, Array: MongooseArray } = mongoose.Schema.Types;

/** Maps a mongoose SchemaType instance onto the column kinds used here. */
function kindOf(schemaType) {
  if (schemaType instanceof ObjectId) return "ref";
  if (schemaType instanceof MongooseArray) {
    // Arrays are stored as JSON text: nothing in this app filters into one
    // ($elemMatch count is 0), so a join table would be premature.
    return "json";
  }

  switch (schemaType.instance) {
    case "String":
      return "string";
    case "Number":
      return "number";
    case "Boolean":
      return "boolean";
    case "Date":
      return "date";
    case "Mixed":
      return "json";
    default:
      return "json";
  }
}

function evaluateDefault(value) {
  if (typeof value !== "function") return value;
  try {
    return value();
  } catch {
    return undefined;
  }
}

/**
 * @param {import("mongoose").Model} model
 * @param {string} table SQLite table name (migrations create it)
 */
export function describeModel(model, table) {
  /** @type {Record<string, object>} */
  const columns = {};

  for (const [path, schemaType] of Object.entries(model.schema.paths)) {
    if (path === "_id" || path.includes(".")) continue;

    // [String] with a default of [] must be treated as a function default.
    const defaultValue = schemaType.options?.default;
    const enumValues = schemaType.options?.enum;

    columns[path] = {
      field: path,
      column: path,
      kind: kindOf(schemaType),
      ref: schemaType.options?.ref ?? null,
      required: Boolean(schemaType.isRequired),
      unique: Boolean(schemaType.options?.unique),
      enum: Array.isArray(enumValues) ? enumValues : null,
      // A factory, not a value: `default: Date.now` must run per insert.
      defaultValue: () => evaluateDefault(defaultValue),
    };
  }

  // mongoose's version key is data in the document (and therefore in the JSON
  // API); keeping it as a column means both stores return byte-identical docs.
  columns.__v = {
    field: "__v",
    column: "__v",
    kind: "number",
    ref: null,
    required: false,
    unique: false,
    enum: null,
    defaultValue: () => 0,
  };

  return {
    name: model.modelName,
    model,
    table,
    columns,
    /** @returns {object[]} columns in declaration order */
    list: () => Object.values(columns),
  };
}

/** Field name -> column metadata, tolerant of `_id`. */
export function columnFor(spec, field) {
  if (field === "_id" || field === "id") {
    return { field: "_id", column: "id", kind: "id", ref: null };
  }
  if (spec.columns[field]) return spec.columns[field];

  // Nested path on a JSON column, e.g. File's `metadata.job_id`.
  const [root, ...rest] = field.split(".");
  const parent = spec.columns[root];
  if (parent && parent.kind === "json" && rest.length > 0) {
    return { ...parent, field, nested: rest.join(".") };
  }
  return null;
}

/** Value -> what goes into the SQLite column. */
export function encodeValue(kind, value) {
  if (value === undefined || value === null) return null;
  switch (kind) {
    case "date":
      return value instanceof Date ? value.getTime() : Number(value);
    case "boolean":
      return value ? 1 : 0;
    case "json":
      return typeof value === "string" ? value : JSON.stringify(value);
    case "number":
      return Number(value);
    case "ref":
      return typeof value === "object" && value._id ? String(value._id) : String(value);
    default:
      return String(value);
  }
}

/** SQLite column -> what the application sees (mongoose-shaped). */
export function decodeValue(kind, value) {
  if (value === undefined) return value;
  if (value === null) return null;
  switch (kind) {
    case "date":
      return new Date(Number(value));
    case "boolean":
      return Boolean(value);
    case "json":
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    case "number":
      return Number(value);
    default:
      return value;
  }
}

/**
 * Row -> plain document with the same shape mongoose's `.lean()` returns:
 * `_id` as a hex string, Dates as Dates, JSON fields as objects, and every
 * column present (missing values are `null`).
 */
export function mapRow(spec, row, fields) {
  const wanted = fields ?? null;
  const doc = { _id: String(row.id) };

  for (const column of spec.list()) {
    if (wanted && !wanted.has(column.field)) continue;
    let value = decodeValue(column.kind, row[column.column]);
    // A JSON column with no value falls back to the schema default, which is
    // what an insert would have written (e.g. metadata: {}).
    if (value === null && column.kind === "json" && column.defaultValue) {
      value = column.defaultValue();
    }
    doc[column.field] = value;
  }

  return doc;
}

/**
 * Mongo document (plain or lean) -> the same shape `mapRow` produces, so both
 * implementations are interchangeable above the repository boundary.
 */
export function mapMongoDoc(spec, doc, fields) {
  if (!doc) return null;
  const wanted = fields ?? null;
  const out = { _id: String(doc._id) };

  for (const column of spec.list()) {
    // A projection drops __v too: mongoose only returns stored fields that the
    // select kept, and both stores must answer with the same keys.
    if (wanted && !wanted.has(column.field)) continue;
    let value = doc[column.field];
    if (value === undefined) value = null;
    // mongoose never applies `default: {}` to a Mixed path, so the document
    // simply lacks the key; SQLite stores/reads the default. Normalise here so
    // both stores answer with the same shape.
    if (value === null && column.kind === "json" && column.defaultValue) {
      value = column.defaultValue();
    }

    if (value !== null && column.kind === "ref" && typeof value === "object") {
      value = String(value._id ?? value);
    } else if (value !== null && column.kind === "date" && !(value instanceof Date)) {
      value = new Date(value);
    } else if (value !== null && column.kind === "json" && typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        // Leave as-is: a string that is not JSON is still the stored value.
      }
    }

    out[column.field] = value;
  }

  return out;
}
