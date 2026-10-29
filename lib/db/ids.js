import { randomUUID } from "node:crypto";

// SQLite ids reproduce an ObjectId byte for byte (12 bytes = 24 hex chars):
//
//   0-7    4-byte seconds since epoch       (chronological ordering)
//   8-17   5 random bytes, fixed per process (collision resistance)
//   18-23  3-byte counter, increments per id (ordering *within* a second)
//
// The counter is the part that matters: without it two ids minted in the same
// second sort arbitrarily, so any list ordered by `_id` — which several do,
// relying on ObjectId's counter — would shuffle.
export const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;

const PROCESS_RANDOM = randomUUID().replace(/-/g, "").slice(0, 10);
let counter = Math.floor(Math.random() * 0xffffff);

/** @returns {string} a 24-hex, time-prefixed, same-second-ordered id */
export function newId() {
  const seconds = Math.floor(Date.now() / 1000)
    .toString(16)
    .padStart(8, "0");
  counter = (counter + 1) % 0x1000000;
  return seconds + PROCESS_RANDOM + counter.toString(16).padStart(6, "0");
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
