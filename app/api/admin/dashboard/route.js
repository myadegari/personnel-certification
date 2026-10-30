import { NextResponse } from "next/server";
import dbConnect from "@/lib/dbConnect";
import { usersRepository } from "@/lib/db/repositories/users";
import { coursesRepository } from "@/lib/db/repositories/courses";
import {
  enrollmentsRepository,
  monthlyCounts,
  countByStatus,
  topCourses as topCoursesByEnrollments,
} from "@/lib/db/repositories/enrollments";
import { hydrateCourses, hydrateUsers } from "@/lib/db/hydrate";
import { requireAdmin } from "@/lib/authGuard";

function monthKeys(count) {
  const keys = [];
  const now = new Date();
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    keys.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
      label: new Intl.DateTimeFormat("fa-IR", { month: "short", year: "numeric" }).format(d),
    });
  }
  return keys;
}

export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;

  try {
    await dbConnect();

    const courseRepository = await coursesRepository();
    const enrollmentRepository = await enrollmentsRepository();
    const userRepository = await usersRepository();

    const [userCount, courseCount, enrollmentCount, pendingEnrollments, certificatesIssued] =
      await Promise.all([
        userRepository.count(),
        courseRepository.count(),
        enrollmentRepository.count(),
        enrollmentRepository.count({ status: "PENDING" }),
        enrollmentRepository.count({ certificateUrl: { $nin: [null, ""] } }),
      ]);

    const months = monthKeys(6);
    const since = new Date();
    since.setMonth(since.getMonth() - 5);
    since.setDate(1);

    // The three $group pipelines and the $lookup that joined course names are
    // now repository calls: grouping in code, names hydrated from Course.
    const [monthMap, statusCounts, rolledUp] = await Promise.all([
      monthlyCounts(enrollmentRepository, { since }),
      countByStatus(enrollmentRepository),
      topCoursesByEnrollments(enrollmentRepository, { limit: 5 }),
    ]);

    const topCourseDocs = await courseRepository.findByIds(rolledUp.map((row) => row.courseId));
    const topCourses = rolledUp
      .map((row) => ({ name: topCourseDocs.get(row.courseId)?.name, count: row.count }))
      // $unwind dropped enrollments whose course no longer exists; keep that.
      .filter((row) => Boolean(row.name));

    const statusAgg = Object.entries(statusCounts).map(([_id, count]) => ({ _id, count }));
    const timeseries = months.map((m) => ({ label: m.label, count: monthMap.get(m.key) || 0 }));

    const statusLabels = { PENDING: "در انتظار", APPROVED: "تایید شده", REJECTED: "رد شده" };
    // $group returns its buckets in arbitrary order, which made the legend
    // (and every before/after snapshot diff) flap. A fixed status order fixes
    // both, and keeps unknown statuses at the end.
    const statusOrder = Object.keys(statusLabels);
    const statusBreakdown = [...statusAgg]
      .sort((a, b) => {
        const rankA = statusOrder.indexOf(a._id);
        const rankB = statusOrder.indexOf(b._id);
        return (rankA === -1 ? statusOrder.length : rankA) - (rankB === -1 ? statusOrder.length : rankB) ||
          String(a._id).localeCompare(String(b._id));
      })
      .map((s) => ({
        name: statusLabels[s._id] || s._id,
        value: s.count,
      }));

    const [recentEnrollments, recentUsers] = await Promise.all([
      enrollmentRepository
        .find({}, { sort: { createdAt: -1 }, limit: 6 })
        .then((rows) => hydrateUsers(rows, ["user"], { fields: ["firstName", "lastName"] }))
        .then((rows) => hydrateCourses(rows, ["course"], { fields: ["name"] })),
      userRepository.find(
        {},
        {
          // `_id` tiebreaker: seeded users share a timestamp, and Mongo and
          // SQLite otherwise return ties in different orders (snapshot flap).
          sort: { createdAt: -1, _id: 1 },
          limit: 4,
          select: "firstName lastName role createdAt",
        }
      ),
    ]);

    const activity = [
      ...recentEnrollments.map((e) => ({
        type: "enrollment",
        createdAt: e.createdAt,
        title: `${e.user?.firstName || ""} ${e.user?.lastName || ""}`.trim() || "کاربر",
        detail: `ثبت‌نام در «${e.course?.name || "دوره"}»`,
      })),
      ...recentUsers.map((u) => ({
        type: "user",
        createdAt: u.createdAt,
        title: `${u.firstName} ${u.lastName}`,
        detail: "کاربر جدید ایجاد شد",
      })),
    ]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 8);

    return NextResponse.json({
      stats: { userCount, courseCount, enrollmentCount, pendingEnrollments, certificatesIssued },
      timeseries,
      statusBreakdown,
      topCourses,
      activity,
    });
  } catch (err) {
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
