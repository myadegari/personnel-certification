// Provisional SQLite schema derived from a fixture.
//
// Phase 0 has no hand-written migrations yet, and building one before the
// repository layer exists would guess at shapes. This derives a throwaway table
// per collection straight from the fixture so the loader and parity harness can
// be proven now; from Phase 2 on, `lib/db/migrations/*.sql` is the source of
// truth and these derived tables are only a test scaffold.

import { MARKERS } from "./extended-json.js";
import { decodeForSqlite } from "./extended-json.js";
import { newId } from "../ids.js";

const NUMERIC = new Set(["INTEGER", "REAL"]);

function inferType(value) {
  if (value === null || value === undefined) return null;

  if (typeof value === "object") {
    if (MARKERS.OID in value) return "TEXT";
    if (MARKERS.DATE in value) return "INTEGER";
    if (MARKERS.BINARY in value) return "TEXT";
    if (MARKERS.LONG in value) return "INTEGER";
    return "TEXT"; // nested object / array -> JSON text
  }

  if (typeof value === "boolean") return "INTEGER";
  if (typeof value === "number") return Number.isInteger(value) ? "INTEGER" : "REAL";
  if (typeof value === "string") return "TEXT";
  return "TEXT";
}

function quote(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/**
 * Builds the column list for one collection: union of every document's keys,
 * types widened to TEXT when a field is inconsistent across documents.
 * @param {string} collection
 * @param {object[]} docs
 */
export function deriveTableSpec(collection, docs) {
  const types = new Map();

  for (const doc of docs) {
    for (const [key, value] of Object.entries(doc)) {
      const inferred = inferType(value);
      if (!inferred) continue;
      const current = types.get(key);
      if (!current) {
        types.set(key, inferred);
      } else if (current !== inferred) {
        types.set(key, NUMERIC.has(current) && NUMERIC.has(inferred) ? "REAL" : "TEXT");
      }
    }
  }

  const columns = [...types.entries()]
    .filter(([key]) => key !== "_id")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, type]) => ({ name: key, type }));

  return { name: collection, columns };
}

/** DDL for a derived spec. */
export function tableDDL(spec) {
  const columns = [
    `${quote("id")} TEXT PRIMARY KEY NOT NULL`,
    ...spec.columns.map((column) => `${quote(column.name)} ${column.type}`),
  ];
  return `CREATE TABLE IF NOT EXISTS ${quote(spec.name)} (${columns.join(", ")})`;
}

/**
 * Inserts every fixture document of one collection into its derived table.
 * @returns {number} number of rows written
 */
export function insertCollection(db, spec, docs) {
  const columns = ["id", ...spec.columns.map((column) => column.name)];
  const sql =
    `INSERT OR REPLACE INTO ${quote(spec.name)} (${columns.map(quote).join(", ")}) ` +
    `VALUES (${columns.map(() => "?").join(", ")})`;
  const statement = db.prepare(sql);

  for (const doc of docs) {
    const row = columns.map((column) => {
      const raw = column === "id" ? (doc._id ?? newId()) : doc[column];
      if (raw === undefined) return null;
      const value = decodeForSqlite(raw);
      return typeof value === "object" && value !== null ? JSON.stringify(value) : value;
    });
    statement.run(...row);
  }

  return docs.length;
}
