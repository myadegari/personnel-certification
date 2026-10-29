// GuestCertificate repository — bulk Excel issuance for people without an
// account. Its id doubles as the certificate's public key, which is why the
// verify path can look guests up by the same id as enrollment certificates.
//
// Tier 1 plus the per-course counts the dashboards ask for by course id.

import GuestCertificate from "@/models/GuestCertificate";
import { defineRepository } from "@/lib/db/repository";

const guests = defineRepository({ model: GuestCertificate, table: "guestcertificates" });

export const mongoGuestCertificates = guests.mongo;
export const sqliteGuestCertificates = guests.sqlite;

/**
 * Completed guest certificates per course id, as a Map.
 * Replaces the three `$group: { _id: "$course" }` aggregations.
 *
 * @param {string[]} courseIds
 * @param {object} [repository] implementation override (parity tests bind one)
 * @returns {Promise<Map<string, number>>}
 */
export async function completedCountsByCourse(courseIds, repository = null) {
  const ids = [...new Set(courseIds.map(String).filter(Boolean))];
  const counts = new Map();
  if (ids.length === 0) return counts;

  const rows = await (repository ?? (await guests.current())).find(
    { course: { $in: ids }, certificateStatus: "completed" },
    { select: "course" }
  );
  for (const row of rows) {
    const key = String(row.course);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

export async function guestCertificatesRepository() {
  return guests.current();
}
