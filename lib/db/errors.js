// Error compatibility between the two stores.
//
// Ten places in the app branch on `err.code === 11000` (duplicate key) and a
// couple read `err.keyValue.courseCode`. SQLite reports the same condition as
// `SQLITE_CONSTRAINT_UNIQUE` with a message, so the repository boundary
// re-shapes it into the mongoose convention instead of rewriting every handler.

const UNIQUE_PREFIX = "UNIQUE constraint failed:";

/**
 * True for a SQLite UNIQUE violation from either driver.
 *
 * bun:sqlite throws `code: "SQLITE_CONSTRAINT_UNIQUE"`; node:sqlite (the
 * Node >= 22.5 fallback in driver.js) throws `code: "ERR_SQLITE_ERROR"` with
 * the extended result code in `errcode` (2067 = SQLITE_CONSTRAINT_UNIQUE).
 * Both carry the same "UNIQUE constraint failed: table.column" message.
 *
 * @param {Error & { code?: string, errcode?: number }} error
 */
function isUniqueViolation(error) {
  if (!String(error?.message ?? "").includes(UNIQUE_PREFIX)) return false;
  const code = String(error?.code ?? "");
  return (
    code.startsWith("SQLITE_CONSTRAINT") ||
    code === "ERR_SQLITE_ERROR" ||
    error?.errcode === 2067
  );
}

/**
 * Parses "table.col, table.col" into column names.
 * @param {string} message
 */
function uniqueColumns(message) {
  const index = message.indexOf(UNIQUE_PREFIX);
  if (index === -1) return null;

  return message
    .slice(index + UNIQUE_PREFIX.length)
    .split(",")
    .map((part) => part.trim().split(".").pop())
    .filter(Boolean);
}

/**
 * Converts a SQLite constraint violation into a mongoose-shaped duplicate-key
 * error, leaving every other error untouched.
 *
 * @param {Error & { code?: string }} error
 * @param {Record<string, unknown>} [values] the document being written, used to
 *   populate `keyValue` (the value is not in the SQLite message)
 * @returns {Error} the original error, or a translated one
 */
export function translateSqliteError(error, values = {}) {
  if (!isUniqueViolation(error)) return error;

  const columns = uniqueColumns(String(error?.message ?? ""));
  if (!columns || columns.length === 0) return error;

  const keyValue = {};
  for (const column of columns) {
    // Keep the value's type: mongoose reports keyValue.number as 1, not "1".
    const value = values?.[column];
    keyValue[column] = value === undefined ? null : value;
  }

  const translated = new Error(
    `E11000 duplicate key error collection: ${columns.join(", ")}`,
    { cause: error }
  );
  // Same class name the MongoDB driver reports, so handlers that branch on
  // err.name behave the same on either store.
  translated.name = "MongoServerError";
  translated.code = 11000;
  translated.keyValue = keyValue;
  return translated;
}

/** True for a duplicate-key failure from either store. */
export function isDuplicateKey(error) {
  return error?.code === 11000;
}
