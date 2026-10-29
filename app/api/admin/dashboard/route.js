import { NextResponse } from "next/server";
import dbConnect from "@/lib/dbConnect";
import User from "@/models/User";
import { coursesRepository } from "@/lib/db/repositories/courses";
import Enrollment from "@/models/Enrollment";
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

    const [userCount, courseCount, enrollmentCount, pendingEnrollments, certificatesIssued] =
      await Promise.all([
        User.countDocuments(),
        courseRepository.count(),
        Enrollment.countDocuments(),
        Enrollment.countDocuments({ status: "PENDING" }),
        Enrollment.countDocuments({ certificateUrl: { $nin: [null, ""] } }),
      ]);

    const months = monthKeys(6);
    const since = new Date();
    since.setMonth(since.getMonth() - 5);
    since.setDate(1);

    const [enrollByMonth, statusAgg, topCourses] = await Promise.all([
      Enrollment.aggregate([
        { $match: { createdAt: { $gte: since } } },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
            count: { $sum: 1 },
          },
        },
      ]),
      Enrollment.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Enrollment.aggregate([
        { $group: { _id: "$course", count: { $sum: 1 } } },
        // Tie-break on _id: two courses with the same enrollment count would
        // otherwise come back in an arbitrary (per-request) order, which makes
        // the "top courses" list shuffle between refreshes and makes any
        // before/after snapshot diff flaky.
        { $sort: { count: -1, _id: 1 } },
        { $limit: 5 },
        {
          $lookup: {
            from: "courses",
            localField: "_id",
            foreignField: "_id",
            as: "course",
          },
        },
        { $unwind: "$course" },
        { $project: { _id: 0, name: "$course.name", count: 1 } },
      ]),
    ]);

    const monthMap = Object.fromEntries(enrollByMonth.map((m) => [m._id, m.count]));
    const timeseries = months.map((m) => ({ label: m.label, count: monthMap[m.key] || 0 }));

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
      Enrollment.find()
        .sort({ createdAt: -1 })
        .limit(6)
        .populate("user", "firstName lastName")
        .populate("course", "name")
        .lean(),
      User.find()
        .sort({ createdAt: -1 })
        .limit(4)
        .select("firstName lastName role createdAt")
        .lean(),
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
