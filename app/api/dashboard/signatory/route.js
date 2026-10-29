import { NextResponse } from "next/server";
import dbConnect from "@/lib/dbConnect";
import { coursesRepository } from "@/lib/db/repositories/courses";
import {
  enrollmentsRepository,
  countByCourse,
  LIVE_ENROLLMENT_FILTER,
} from "@/lib/db/repositories/enrollments";
import { completedCountsByCourse } from "@/lib/db/repositories/guest-certificates";
import { requireVerified } from "@/lib/authGuard";

// GET /api/dashboard/signatory
// Courses where the caller is the first or second signatory (any visibility),
// each with the number of certificates issued for it. Read-only overview that
// backs the user-panel "courses I sign" view. Scoped to the caller's own id,
// so a non-signatory simply gets an empty list (no role gate needed).
export async function GET() {
  const { session, error } = await requireVerified();
  if (error) return error;

  try {
    await dbConnect();
    const me = session.user.id;

    const courses = await (
      await coursesRepository()
    ).find(
      { $or: [{ signatory: me }, { signatory2: me }] },
      {
        select: "_id name courseCode date duration organizingUnit visibility signatory signatory2",
        sort: { date: -1 },
      }
    );

    const courseIds = courses.map((c) => c._id);

    const enrollmentRepository = await enrollmentsRepository();
    const [enrollMap, guestMap] = await Promise.all([
      countByCourse(enrollmentRepository, {
        courseIds,
        match: {
          status: "APPROVED",
          certificateStatus: "completed",
          ...LIVE_ENROLLMENT_FILTER,
        },
      }),
      completedCountsByCourse(courseIds),
    ]);

    const coursesData = courses.map((c) => {
      const isPrimary = String(c.signatory || "") === String(me);
      const isSecondary = String(c.signatory2 || "") === String(me);
      const issued = (enrollMap.get(String(c._id)) || 0) + (guestMap.get(String(c._id)) || 0);
      return {
        _id: c._id,
        name: c.name,
        courseCode: c.courseCode,
        date: c.date,
        duration: c.duration,
        organizingUnit: c.organizingUnit,
        visibility: c.visibility || "PUBLIC",
        role: isPrimary && isSecondary ? "both" : isPrimary ? "primary" : "secondary",
        stats: { issued },
      };
    });

    return NextResponse.json({ courses: coursesData });
  } catch (err) {
    console.error("Dashboard signatory error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
