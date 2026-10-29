// App-level hydration — the piece that makes per-model cutovers possible.
//
// Mongoose's populate() joins inside the database. The moment one side of the
// join lives in SQLite and the other in Mongo, no query can do that. So the
// repositories return ids, and this module resolves them in JavaScript, which
// works across two stores and keeps working when both are on SQLite.
//
//   await hydrateDeputies(courses, ["deputy"], { fields: ["name", "number"] });
//   await hydrateUsers(courses, ["signatory.deputy"], { fields: ["name", "units"] });
//
// Records must be plain objects (`.lean()`), which is what the call sites were
// already producing after their populate() calls.

import { deputiesRepository, asDeputy } from "./repositories/deputies";
import { usersRepository, asUser } from "./repositories/users";
import { coursesRepository } from "./repositories/courses";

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

/**
 * Replaces references at the given dot-paths with populated objects.
 *
 * One lookup per path group: every id across the whole record set is resolved
 * in a single repository call, not one per row.
 *
 * @param {object|object[]} records lean documents (mutated in place)
 * @param {string[]} paths e.g. ["deputy", "signatory.deputy"]
 * @param {{ fields?: string[], repository?: object, project: (doc: object) => object }} options
 * @returns {Promise<object|object[]>} the same records, for chaining
 */
async function hydrateRefs(records, paths, options) {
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

  const repository = options.repository ?? (await options.resolveRepository());
  const byId = await repository.findByIds([...ids]);

  for (const record of list) {
    for (const path of paths) {
      const id = refId(readPath(record, path));
      if (!id) continue;
      const row = byId.get(id);
      // Leave the original id in place when the target is gone, so the UI shows
      // a dead reference instead of silently dropping the field.
      if (row) writePath(record, path, options.project(row, options.fields));
    }
  }

  return records;
}

// What populate() used to return for the call sites that consumed it. Kept as
// explicit defaults so ids stay deterministic in snapshots (no timestamps).
const DEFAULT_DEPUTY_FIELDS = ["name", "number", "units"];
const DEFAULT_USER_FIELDS = ["firstName", "lastName"];
const DEFAULT_COURSE_FIELDS = ["name", "courseCode", "date"];

function pick(doc, fields, defaults) {
  // "*" keeps the whole document: some call sites populated the full course
  // and the client reads fields beyond the common projection.
  if (fields === "*") return { ...doc };

  const out = { _id: doc._id };
  for (const field of fields ?? defaults) out[field] = doc[field];
  return out;
}

/**
 * @param {object|object[]} records lean documents (mutated in place)
 * @param {string[]} paths e.g. ["deputy", "signatory.deputy"]
 * @param {{ fields?: string[], repository?: object }} [options]
 */
export async function hydrateDeputies(records, paths, options = {}) {
  return hydrateRefs(records, paths, {
    ...options,
    resolveRepository: deputiesRepository,
    project: (doc, fields) => pick(asDeputy(doc), fields, DEFAULT_DEPUTY_FIELDS),
  });
}

/**
 * User references. `fields` should name exactly what the old populate()
 * selected; the password is never included unless it is asked for by name.
 *
 * @param {object|object[]} records lean documents (mutated in place)
 * @param {string[]} paths e.g. ["signatory", "user"]
 * @param {{ fields?: string[], repository?: object }} [options]
 */
export async function hydrateUsers(records, paths, options = {}) {
  return hydrateRefs(records, paths, {
    ...options,
    resolveRepository: usersRepository,
    project: (doc, fields) => pick(asUser(doc), fields, DEFAULT_USER_FIELDS),
  });
}

/**
 * Course references (e.g. a guest certificate's course, or an enrollment's).
 *
 * @param {object|object[]} records lean documents (mutated in place)
 * @param {string[]} paths e.g. ["course"]
 * @param {{ fields?: string[], repository?: object }} [options]
 */
export async function hydrateCourses(records, paths, options = {}) {
  return hydrateRefs(records, paths, {
    ...options,
    resolveRepository: coursesRepository,
    project: (doc, fields) => pick(doc, fields, DEFAULT_COURSE_FIELDS),
  });
}
