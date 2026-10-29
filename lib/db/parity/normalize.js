// Canonical comparison for parity checks.
//
// Mongo returns ObjectIds, Dates, BSON Longs and (sometimes) Buffers; SQLite
// returns hex strings, epoch-ms integers and base64 strings. `normalize` maps
// both sides into the same plain shape so a single deepEqual can prove the two
// implementations agree.

function isObjectIdLike(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    (value._bsontype === "ObjectId" || typeof value.toHexString === "function")
  );
}

/**
 * @param {unknown} value
 * @returns {unknown} plain JSON-safe value with stable key order
 */
export function normalize(value) {
  if (value === null || value === undefined) return null;

  if (value instanceof Date) return value.getTime();
  if (isObjectIdLike(value)) return value.toHexString().toLowerCase();
  if (typeof value === "bigint") return Number(value);
  if (Buffer.isBuffer(value)) return value.toString("base64");
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  if (value?._bsontype === "Long") return Number(value.toString());
  if (value?._bsontype === "Decimal128") return Number(value.toString());

  if (Array.isArray(value)) return value.map(normalize);

  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const normalized = normalize(value[key]);
      if (normalized === null && value[key] === undefined) continue;
      out[key] = normalized;
    }
    return out;
  }

  // JSON numbers are doubles: 1 and 1.0 render identically, which is what we
  // want (mongoose stores Number as double, SQLite as INTEGER/REAL).
  return value;
}

/** Stable string form, for snapshot files and quick equality. */
export function canonicalize(value) {
  return JSON.stringify(normalize(value), null, 2);
}

/**
 * Structural diff with readable paths. Returns [] when the values match.
 * @param {unknown} expected
 * @param {unknown} actual
 * @param {string} [path]
 * @returns {string[]}
 */
export function diff(expected, actual, path = "$") {
  const a = normalize(expected);
  const b = normalize(actual);

  if (a === b) return [];

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return [`${path}: length ${a.length} vs ${b.length}`];
    }
    return a.flatMap((item, index) => diff(item, b[index], `${path}[${index}]`));
  }

  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    const out = [];
    for (const key of keys) {
      if (!(key in a)) {
        out.push(`${path}.${key}: missing on left`);
        continue;
      }
      if (!(key in b)) {
        out.push(`${path}.${key}: missing on right`);
        continue;
      }
      out.push(...diff(a[key], b[key], `${path}.${key}`));
    }
    return out;
  }

  return [`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`];
}

/**
 * Deterministic ordering for row sets where the query has no ORDER BY.
 * @template T
 * @param {T[]} rows
 */
export function sortById(rows) {
  return [...rows].sort((x, y) => {
    const ax = String(x?.id ?? x?._id ?? "");
    const by = String(y?.id ?? y?._id ?? "");
    return ax.localeCompare(by);
  });
}
