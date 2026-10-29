// Course repository — the catalog entry every dashboard counts against.
//
// Tier 1 only: the one query that needed more than CRUD is the course-sequence
// claim in lib/certificateService.js, and its filter ($or + $exists + $ne) is
// inside what the compiler supports, so it stays a findOneAndUpdate.
//
// `deputy`, `signatory` and `unitStamp` are refs: they stay ids here and are
// hydrated in application code (lib/db/hydrate.js).

import Course from "@/models/Course";
import { defineRepository } from "@/lib/db/repository";

const courses = defineRepository({ model: Course, table: "courses" });

/** Mongo implementation (parity tests bind it to their own connection). */
export const mongoCourses = courses.mongo;

/** SQLite implementation. */
export const sqliteCourses = courses.sqlite;

/** The implementation the application should use, per SQLITE_MODELS. */
export async function coursesRepository() {
  return courses.current();
}
