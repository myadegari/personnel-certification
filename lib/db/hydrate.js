// App-level hydration — the piece that makes per-model cutovers possible.
//
// Mongoose's populate() joins inside the database. The moment one side of the
// join lives in SQLite and the other in Mongo, no query can do that. So the
// repositories return ids, and this module resolves them in JavaScript, which
// works across two stores and keeps working when both are on SQLite.
//
//   await hydrateDeputies(courses, ["deputy"], { fields: ["name", "number"] });
//   await hydrateDeputies(courses, ["signatory.deputy"], { fields: ["name", "units"] });
//
// Records must be plain objects (`.lean()`), which is what the call sites were
// already producing after their populate() calls.

import { deputiesRepository, asDeputy } from "./repositories/deputies";

function readPath(record, path) {
  return path
    .split(".")
    .reduce((value, key) => (value && typeof value === "object" ? value[key] : undefined), record);
}

function writePath(record, path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  const target = keys.reduce(
    (value, key) => (value && typeof value === "object" ? value[key] : undefined),
    record
  );
  if (target && typeof target === "object") target[last] = value;
}

/** ObjectId | 24-hex string | populated doc -> id, or null. */
export function refId(ref) {
  if (!ref) return null;
  if (typeof ref === "object") {
    if (ref._id) return String(ref._id);
    if (typeof ref.toHexString === "function") return ref.toHexString().toLowerCase();
    return null;
  }
  return String(ref);
}

// What populate() used to return for the call sites that consumed it. Kept as
// an explicit default so ids stay deterministic in snapshots (no timestamps).
const DEFAULT_DEPUTY_FIELDS = ["name", "number", "units"];

function pick(doc, fields) {
  const out = { _id: doc._id };
  for (const field of fields ?? DEFAULT_DEPUTY_FIELDS) out[field] = doc[field];
  return out;
}

/**
 * Replaces deputy references at the given dot-paths with populated objects.
 *
 * @param {object|object[]} records lean documents (mutated in place)
 * @param {string[]} paths e.g. ["deputy", "signatory.deputy"]
 * @param {{ fields?: string[], repository?: object }} [options] which deputy
 *   fields to keep, and an optional repository override for tests
 * @returns {Promise<object|object[]>} the same records, for chaining
 */
export async function hydrateDeputies(records, paths, options = {}) {
  const list = Array.isArray(records) ? records : [records];
  if (list.length === 0) return records;

  const ids = new Set();
  for (const record of list) {
    for (const path of paths) {
      const id = refId(readPath(record, path));
      if (id) ids.add(id);
    }
  }
  if (ids.size === 0) return records;

  const repository = options.repository ?? (await deputiesRepository());
  const byId = await repository.findByIds([...ids]);

  for (const record of list) {
    for (const path of paths) {
      const id = refId(readPath(record, path));
      if (!id) continue;
      const deputy = byId.get(id);
      // Leave the original id in place when the deputy is gone, so the UI shows
      // a dead reference instead of silently dropping the field.
      if (deputy) writePath(record, path, pick(asDeputy(deputy), options.fields));
    }
  }

  return records;
}
