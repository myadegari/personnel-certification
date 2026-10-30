import { getServerSession } from "next-auth";
import { authOptions } from "../../auth/[...nextauth]/route";
import dbConnect from "@/lib/dbConnect";
import { enrollmentsRepository, LIVE_ENROLLMENT_FILTER } from "@/lib/db/repositories/enrollments";
import { coursesRepository } from "@/lib/db/repositories/courses";
import mongoose from "mongoose";
import { usersRepository } from "@/lib/db/repositories/users";

export async function GET(request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return new Response(JSON.stringify({ message: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (!mongoose.Types.ObjectId.isValid(session.user.id)) {
      return new Response(JSON.stringify({ message: "Invalid user ID" }), {
        status: 400,
      });
    }

    await dbConnect();

    const { searchParams } = new URL(request.url);
    const startTimestampStr = searchParams.get("startTimestamp");
    const endTimestampStr = searchParams.get("endTimestamp");

    // ✅ 1. Convert timestamps from strings to numbers
    const startTimestamp = startTimestampStr ? parseInt(startTimestampStr, 10) : null;
    const endTimestamp = endTimestampStr ? parseInt(endTimestampStr, 10) : null;

    const dbUser = await (await usersRepository()).findById(session.user.id);
    const matchFilter = {
      user: dbUser._id,
      status: "APPROVED",
      ...LIVE_ENROLLMENT_FILTER,
    };

    // The old pipeline joined courses with $lookup, which cannot cross stores.
    // The join now happens in application code: approved enrollments first,
    // then their courses (missing/deleted courses drop out exactly like the
    // $unwind did).
    const enrollments = await (await enrollmentsRepository()).find(matchFilter, {
      select: "course",
    });
    const courseIds = [...new Set(enrollments.map((row) => String(row.course)).filter(Boolean))];

    const hasWindow = Boolean(startTimestamp && endTimestamp);
    const courses = courseIds.length
      ? await (
          await coursesRepository()
        ).find(
          {
            _id: { $in: courseIds },
            ...(hasWindow ? { date: { $gte: startTimestamp, $lt: endTimestamp } } : {}),
          },
          { select: "duration" }
        )
      : [];

    const totalAnnualHours = courses.reduce((sum, course) => sum + (Number(course.duration) || 0), 0);
    
    return new Response(
      JSON.stringify({
        annualHours: totalAnnualHours,
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    console.error("API Error:", error);
    return new Response(
      JSON.stringify({
        message: "Internal Server Error",
        ...(process.env.NODE_ENV === "development" && {
          error: error.message,
        }),
      }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
}