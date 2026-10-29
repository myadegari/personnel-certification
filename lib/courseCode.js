import { coursesRepository } from "@/lib/db/repositories/courses";

/** Find an unused 5-digit numeric course code (retried by the caller on a rare duplicate race). */
export async function generateUniqueCourseCode() {
  const repository = await coursesRepository();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const code = String(Math.floor(10000 + Math.random() * 90000));
    const exists = await repository.exists({ courseCode: code });
    if (!exists) return code;
  }
  throw new Error("Could not allocate a unique course code");
}
