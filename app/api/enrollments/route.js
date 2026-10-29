import mongoose from "mongoose";
import dbConnect from "@/lib/dbConnect";
import { enrollmentsRepository } from "@/lib/db/repositories/enrollments";
import { coursesRepository } from "@/lib/db/repositories/courses";
import { requireVerified } from "@/lib/authGuard";
import { recordAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCE_TYPES } from "@/lib/audit";


export async function POST(request) {
  const { session, error } = await requireVerified();
  if (error) {
    // Keep the {message} shape the client reads while surfacing the real
    // reason (unauthenticated vs account-not-yet-verified).
    const message =
      error.status === 403
        ? "حساب کاربری شما هنوز تایید نشده است."
        : "ابتدا وارد شوید.";
    return new Response(JSON.stringify({ message }), { status: error.status });
  }

  try {
    const { courseId } = await request.json();
    if (!courseId || !mongoose.Types.ObjectId.isValid(String(courseId))) {
      return new Response(JSON.stringify({ message: "شناسه دوره الزامی است." }), { status: 400 });
    }

    await dbConnect();

     // --- Validation Logic Start ---

     const course = await (await coursesRepository()).findById(courseId);
     if (!course) {
         return new Response(JSON.stringify({ message: "دوره مورد نظر یافت نشد." }), { status: 404 });
     }

     // Deputy-owned courses are private: certificates are issued directly by
     // the deputy head, users can never enroll.
     if (course.visibility === "DEPUTY") {
         return new Response(JSON.stringify({ message: "این دوره قابل ثبت‌نام نیست." }), { status: 403 });
     }

     // 1. Check registration deadline
     // The deadline is either a custom deadline set by an admin, or the end of the day after the course start date.
     // The extra 86399 seconds make the deadline 23:59:59 on the day after the course date.
     const deadline = course.enrollmentDeadline || (course.date + 86399); 
     const now = Math.floor(Date.now() / 1000); // Current time in seconds
 
     if (now > deadline) {
          return new Response(JSON.stringify({ message: "مهلت ثبت‌نام این دوره به پایان رسیده است." }), { status: 403 });
     }
 
     // 2. Check enrollment limit (if it exists)
     if (course.enrollmentLimit && course.enrollmentLimit > 0) {
       const approvedEnrollmentsCount = await (await enrollmentsRepository()).count({
         course: courseId,
         status: 'APPROVED',
       });
 
       if (approvedEnrollmentsCount >= course.enrollmentLimit) {
          return new Response(JSON.stringify({ message: "ظرفیت این دوره تکمیل شده است." }), { status: 403 });
       }
     }
 
     // --- Validation Logic End ---
    // Check if user is already enrolled
    const enrollmentRepository = await enrollmentsRepository();
    const existingEnrollment = await enrollmentRepository.findOne({
      user: session.user.id,
      course: courseId,
    });

    if (existingEnrollment) {
      return new Response(JSON.stringify({ message: "شما قبلاً در این دوره ثبت‌نام کرده‌اید." }), { status: 409 });
    }

    // Create new enrollment request
    await enrollmentRepository.create({
      user: session.user.id,
      course: courseId,
      status: 'PENDING',
      metadata:{
        courseStatus:"EXIST"
      }
    });

    await recordAuditEvent({
      request,
      session,
      action: AUDIT_ACTIONS.ENROLL,
      resourceType: AUDIT_RESOURCE_TYPES.COURSE,
      resourceId: courseId,
      metadata: { courseName: course.name },
    });

    return new Response(JSON.stringify({ message: "درخواست ثبت‌نام شما با موفقیت ارسال شد." }), { status: 201 });

  } catch (error) {
    console.error("Enrollment Error:", error);
    return new Response(JSON.stringify({ message: "خطای سرور." }), { status: 500 });
  }
}