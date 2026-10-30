import { NextResponse } from "next/server";
import dbConnect from "@/lib/dbConnect";
import { usersRepository } from "@/lib/db/repositories/users";
import { coursesRepository } from "@/lib/db/repositories/courses";
import {
  enrollmentsRepository,
  countByCourse,
  LIVE_ENROLLMENT_FILTER,
} from "@/lib/db/repositories/enrollments";
import { completedCountsByCourse } from "@/lib/db/repositories/guest-certificates";
import { hydrateDeputies, hydrateUsers } from "@/lib/db/hydrate";
import { requireVerified } from "@/lib/authGuard";
import { ROLES } from "@/lib/roles";

// GET /api/dashboard/deputy
// Tracking data for a DEPUTY_HEAD: their deputy, its courses (with
// enrollment stats and deadlines) and the certificates issued for them.
export async function GET() {
  const { session, error } = await requireVerified();
  if (error) return error;

  if (session.user.role !== ROLES.DEPUTY_HEAD) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    await dbConnect();

    const user = await (await usersRepository()).findById(session.user.id);
    // Hydrated in-app: deputies may live in SQLite while users are in Mongo.
    await hydrateDeputies(user, ["headedDeputy"]);

    if (!user?.headedDeputy) {
      return NextResponse.json(
        { error: "برای شما معاونتی تعیین نشده است." },
        { status: 400 }
      );
    }

    const deputy = user.headedDeputy;

    // Deputy heads only manage their own PRIVATE courses; PUBLIC center
    // courses are never surfaced here. Signatories are populated (with their
    // deputy + units) so the edit dialog can prefill them without a refetch.
    const courses = await (
      await coursesRepository()
    ).find(
      { deputy: deputy._id, visibility: "DEPUTY" },
      { sort: { date: -1 } }
    );

    await hydrateUsers(courses, ["signatory", "signatory2"], {
      fields: ["firstName", "lastName", "deputy"],
    });
    await hydrateDeputies(courses, ["signatory.deputy", "signatory2.deputy"], {
      fields: ["name", "units"],
    });

    const courseIds = courses.map((c) => c._id);

    // Per-course counts. "issued" is the number of completed certificates for a
    // course: approved+completed enrollments plus completed guest certificates.
    // (Certificate numbers are now sequenced per deputy/year, so there is no
    // longer a per-course counter to read from.)
    const enrollmentRepository = await enrollmentsRepository();
    const [pendingMap, approvedMap, completedMap, guestCompletedCounts] =
      await Promise.all([
        countByCourse(enrollmentRepository, {
          courseIds,
          match: { status: "PENDING", ...LIVE_ENROLLMENT_FILTER },
        }),
        countByCourse(enrollmentRepository, {
          courseIds,
          match: { status: "APPROVED", ...LIVE_ENROLLMENT_FILTER },
        }),
        countByCourse(enrollmentRepository, {
          courseIds,
          match: { status: "APPROVED", certificateStatus: "completed", ...LIVE_ENROLLMENT_FILTER },
        }),
        completedCountsByCourse(courseIds),
      ]);
    // Completed guest certificates per course, resolved through the repository
    // (a Map) instead of a $group aggregation.
    const guestCompletedMap = Object.fromEntries(guestCompletedCounts);

    const coursesData = courses.map((c) => {
      const issuedCount =
        (completedMap.get(String(c._id)) || 0) + (guestCompletedMap[String(c._id)] || 0);
      return {
        _id: c._id,
        name: c.name,
        courseCode: c.courseCode,
        courseSeq: c.courseSeq ?? null,
        date: c.date,
        enrollmentDeadline: c.visibility === "DEPUTY" ? null : (c.enrollmentDeadline || c.date + 86399),
        duration: c.duration,
        organizingUnit: c.organizingUnit,
        organizingUnits: c.organizingUnits || [],
        organizingUnit2: c.organizingUnit2 || "",
        organizingUnits2: c.organizingUnits2 || [],
        signatory: c.signatory || null,
        signatory2: c.signatory2 || null,
        unitStamp: c.unitStamp || null,
        unitStamp2: c.unitStamp2 || null,
        visibility: c.visibility || "PUBLIC",
        stats: {
          pending: pendingMap.get(String(c._id)) || 0,
          approved: approvedMap.get(String(c._id)) || 0,
          completed: completedMap.get(String(c._id)) || 0,
          issued: issuedCount,
        },
      };
    });

    return NextResponse.json({
      deputy: {
        name: deputy.name,
        number: deputy.number,
        units: deputy.units || [],
      },
      courses: coursesData,
    });
  } catch (err) {
    console.error("Dashboard deputy error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
