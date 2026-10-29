// Enrollment repository — Tier 1 plus the aggregation shapes the dashboards
// actually ask for (docs §7). Each helper takes the Tier-1 implementation it
// should read from, so the same code serves Mongo, SQLite, and the parity
// tests, and both backends cannot drift.
//
// Trade-off, deliberate: grouping happens in JavaScript over the selected
// columns rather than in SQL. At this app's size (25 enrollments in the demo
// fixture, thousands at most in production) that is free, and it guarantees
// identical results — including the tie-breaking order the snapshot diff
// depends on. If a table ever grows into the millions, these four functions
// are the place to hand-translate into GROUP BY.

import Enrollment from "@/models/Enrollment";
import { defineRepository } from "@/lib/db/repository";

const enrollments = defineRepository({ model: Enrollment, table: "enrollments" });

/**
 * Soft-delete marker written when the parent course is deleted. Reads MUST
 * include it so enrollments of deleted courses never surface. Lives here (and
 * is re-exported by models/Enrollment.js) so routes stop importing the model
 * just for a constant.
 */
export const LIVE_ENROLLMENT_FILTER = { "metadata.courseStatus": { $ne: "PERISH" } };

export const mongoEnrollments = enrollments.mongo;
export const sqliteEnrollments = enrollments.sqlite;

/**
 * Status -> count, e.g. { PENDING: 6, APPROVED: 17 }.
 * Replaces three `$group: { _id: "$status" }` pipelines.
 *
 * @param {object} repository
 * @param {object} [filter]
 * @returns {Promise<Record<string, number>>}
 */
export async function countByStatus(repository, filter = {}) {
  const rows = await repository.find(filter, { select: "status" });
  const counts = {};
  for (const row of rows) counts[row.status] = (counts[row.status] || 0) + 1;
  return counts;
}

/**
 * Enrollments created since `since`, grouped by UTC month ("2026-10").
 * Replaces `$group: { _id: { $dateToString: ... } }`; UTC on both sides.
 *
 * @param {object} repository
 * @param {{ since: Date|string|number }} options
 * @returns {Promise<Map<string, number>>}
 */
export async function monthlyCounts(repository, { since }) {
  const rows = await repository.find(
    { createdAt: { $gte: new Date(since) } },
    { select: "createdAt" }
  );

  const counts = new Map();
  for (const row of rows) {
    const date = new Date(row.createdAt);
    const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

/**
 * Per-course counts, for the "issued certificates" columns of the signatory
 * and deputy dashboards. Replaces four `$group: { _id: "$course" }` pipelines.
 *
 * @param {object} repository
 * @param {{ courseIds?: string[], match?: object }} [options]
 * @returns {Promise<Map<string, number>>}
 */
export async function countByCourse(repository, { courseIds, match = {} } = {}) {
  const filter = { ...match };
  if (courseIds) filter.course = { $in: courseIds.map(String) };

  const rows = await repository.find(filter, { select: "course" });
  const counts = new Map();
  for (const row of rows) {
    const key = String(row.course);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

/**
 * Top courses by enrollment count. Returns ids only — names belong to Course
 * and are hydrated by the caller (the old pipeline's $lookup owned that join,
 * and $unwind dropped courses that no longer exist; hydration does the same).
 *
 * @param {object} repository
 * @param {{ limit?: number }} [options]
 * @returns {Promise<Array<{ courseId: string, count: number }>>}
 */
export async function topCourses(repository, { limit = 5 } = {}) {
  const rows = await repository.find({}, { select: "course" });

  const counts = new Map();
  for (const row of rows) {
    const key = row.course ? String(row.course) : null;
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  // count desc, then id asc: the same total order as the Mongo $sort, so ties
  // cannot reorder between requests or between backends.
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([courseId, count]) => ({ courseId, count }));
}

export async function enrollmentsRepository() {
  return enrollments.current();
}
