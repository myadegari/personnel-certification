import { randomUUID } from "node:crypto";

// Mongo ObjectIds are 12 bytes = 24 hex chars, and their first 4 bytes are a
// big-endian timestamp. Code (and 12 files' worth of isValidObjectId checks)
// depends on that shape, and several lists rely on sorting by `_id` to get
// chronological order, so SQLite ids keep the same layout:
//
//   0-7   seconds since epoch, hex          (monotonic-ish, sortable)
//   8-23  randomness                        (matches ObjectId's collision odds)
export const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;

/** @returns {string} a 24-hex, time-prefixed id */
export function newId() {
  const seconds = Math.floor(Date.now() / 1000)
    .toString(16)
    .padStart(8, "0");
  return seconds + randomUUID().replace(/-/g, "").slice(0, 16);
}

/** Mirrors mongoose.isValidObjectId for the ids this app produces. */
export function isValidId(value) {
  return typeof value === "string" && OBJECT_ID_PATTERN.test(value);
}

/** Extracts the creation second from a time-prefixed id (testing/debugging). */
export function idTimestamp(id) {
  if (!isValidId(id)) return null;
  return parseInt(id.slice(0, 8), 16) * 1000;
}
