// Lossless JSON encoding for MongoDB documents, so one fixture can be loaded
// into both backends during the migration.
//
// Markers follow a subset of Mongo Extended JSON:
//   ObjectId -> { "$oid": "<24 hex>" }
//   Date     -> { "$date": <epoch ms> }
//   Binary   -> { "$binary": "<base64>" }
//   Long     -> { "$long": "<decimal string>" }
//
// The markers are kept (rather than flattening to plain strings/numbers) so the
// Mongo loader can rebuild the original BSON types while the SQLite loader can
// store the natural scalar: hex TEXT, epoch-ms INTEGER, base64 TEXT.

const OID = "$oid";
const DATE = "$date";
const BINARY = "$binary";
const LONG = "$long";

function isObjectId(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    (value._bsontype === "ObjectId" || typeof value.toHexString === "function")
  );
}

function isLong(value) {
  return value !== null && typeof value === "object" && value._bsontype === "Long";
}

function isBinary(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    (value._bsontype === "Binary" || value._bsontype === "Uint8Array") &&
    typeof value.buffer === "object"
  );
}

/**
 * Converts a live value (from a Mongo driver) into fixture JSON.
 * @param {unknown} value
 * @returns {unknown}
 */
export function encode(value) {
  if (value === null || value === undefined) return null;

  if (value instanceof Date) return { [DATE]: value.getTime() };
  if (isObjectId(value)) return { [OID]: value.toHexString().toLowerCase() };
  if (isLong(value)) return { [LONG]: value.toString() };
  if (Buffer.isBuffer(value)) return { [BINARY]: value.toString("base64") };
  if (value instanceof Uint8Array) {
    return { [BINARY]: Buffer.from(value).toString("base64") };
  }
  if (Array.isArray(value)) return value.map(encode);

  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      if (value[key] === undefined) continue;
      out[key] = encode(value[key]);
    }
    return out;
  }

  // number | string | boolean
  return value;
}

/**
 * Rebuilds a value for insertion through the Mongo driver.
 * @param {unknown} value
 */
export function decodeForMongo(value, ObjectId) {
  if (Array.isArray(value)) return value.map((item) => decodeForMongo(item, ObjectId));

  if (value && typeof value === "object") {
    if (OID in value) return new ObjectId(String(value[OID]));
    if (DATE in value) return new Date(Number(value[DATE]));
    if (BINARY in value) return Buffer.from(String(value[BINARY]), "base64");
    if (LONG in value) return Number(value[LONG]);

    const out = {};
    for (const key of Object.keys(value)) {
      out[key] = decodeForMongo(value[key], ObjectId);
    }
    return out;
  }

  return value;
}

/**
 * Converts a fixture value into what a SQLite column stores: hex TEXT for ids,
 * epoch-ms INTEGER for dates, base64 TEXT for binary, plain JSON for the rest.
 * @param {unknown} value
 */
export function decodeForSqlite(value) {
  if (Array.isArray(value)) return JSON.stringify(decodeDeep(value));

  if (value && typeof value === "object") {
    const decoded = decodeDeep(value);
    // A marker at the top level is a scalar (id, date, binary); a real object
    // or array becomes JSON text — stringified exactly once, not per level.
    return decoded && typeof decoded === "object" ? JSON.stringify(decoded) : decoded;
  }

  return value;
}

/**
 * Rebuilds the JavaScript value with every nested marker decoded, so the
 * caller can stringify the whole structure once. Stringifying each level would
 * double-encode nested objects (`data.signatory` became a quoted JSON string).
 */
function decodeDeep(value) {
  if (Array.isArray(value)) return value.map(decodeDeep);

  if (value && typeof value === "object") {
    if (OID in value) return String(value[OID]).toLowerCase();
    if (DATE in value) return Number(value[DATE]);
    if (BINARY in value) return String(value[BINARY]);
    if (LONG in value) return Number(value[LONG]);

    const out = {};
    for (const key of Object.keys(value)) out[key] = decodeDeep(value[key]);
    return out;
  }

  return value;
}

export const MARKERS = { OID, DATE, BINARY, LONG };
