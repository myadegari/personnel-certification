import mongoose from "mongoose";
import { coursesRepository } from "@/lib/db/repositories/courses";
import { hydrateDeputies, hydrateUsers } from "@/lib/db/hydrate";
import { usersRepository } from "@/lib/db/repositories/users";
import { enrollmentsRepository } from "@/lib/db/repositories/enrollments";
import { guestCertificatesRepository } from "@/lib/db/repositories/guest-certificates";
import { processCertificateGeneration } from "@/lib/certificateService";
import { RENDER_USER_FIELDS } from "@/lib/certificateRenderData";
import { requireVerified } from "@/lib/authGuard";
import { isStaffRole, ROLES } from "@/lib/roles";
import { toPersianDigits } from "@/lib/persian-date";

export function deputyIdOf(course) {
  if (!course?.deputy) return null;
  if (typeof course.deputy === "object" && course.deputy?._id) return String(course.deputy._id);
  return String(course.deputy);
}

// nationalIds are stored in either Latin or Persian digits; match both.
export async function findUserByNationalId(nationalId) {
  return (await usersRepository()).findOne({
    nationalId: { $in: [nationalId, toPersianDigits(String(nationalId))] },
  });
}

/**
 * Auth for certificate issuance: staff (ADMIN/SUPERADMIN) may issue for any
 * course; a DEPUTY_HEAD only for courses owned by their headed deputy.
 * Returns { session, course } or { error: NextResponse }.
 */
export async function authorizeIssue(session, courseId) {
  if (!mongoose.Types.ObjectId.isValid(courseId)) {
    return { error: "دوره نامعتبر است.", status: 400 };
  }
  const course = await (await coursesRepository()).findById(courseId);
  if (!course) {
    return { error: "دوره یافت نشد.", status: 404 };
  }

  // populate() cannot cross stores: resolve the signatories and the deputy
  // through their repositories instead.
  await hydrateUsers(course, ["signatory", "signatory2"], {
    fields: RENDER_USER_FIELDS,
  });
  await hydrateDeputies(course, ["deputy", "signatory.deputy", "signatory2.deputy"]);

  if (isStaffRole(session.user.role)) return { session, course };
  if (session.user.role !== ROLES.DEPUTY_HEAD) {
    return { error: "Forbidden", status: 403 };
  }
  const user = await (await usersRepository()).findById(session.user.id);
  const headed = user?.headedDeputy ? String(user.headedDeputy) : null;
  if (!headed || headed !== deputyIdOf(course)) {
    return { error: "Forbidden", status: 403 };
  }
  // Deputy heads may only issue for their own PRIVATE courses, never PUBLIC
  // center courses.
  if (course.visibility !== "DEPUTY") {
    return { error: "این دوره قابل صدور توسط معاونت نیست.", status: 403 };
  }
  return { session, course };
}

// Ensure an APPROVED enrollment for (user, course) and issue its certificate.
// issueDate (unix seconds) optionally back/forward-dates the certificate.
// Returns { skipped, reason?, certificateUniqueId? }.
export async function issueForExistingUser(user, course, { issueDate = null } = {}) {
  const enrollmentRepository = await enrollmentsRepository();
  const enrollment = await enrollmentRepository.findOne({
    user: user._id,
    course: course._id,
  });

  if (enrollment?.status === "APPROVED") {
    if (enrollment.certificateStatus === "completed") {
      return { skipped: true, reason: "گواهی قبلاً صادر شده است." };
    }
    return { skipped: true, reason: "ثبت‌نام قبلاً تایید شده و در حال پردازش است." };
  }
  if (enrollment?.status === "REJECTED") {
    return { skipped: true, reason: "ثبت‌نام این کاربر قبلاً رد شده است." };
  }

  // The enrollment the certificate belongs to: an existing row, or one created
  // first so its id can serve as the certificate's public key.
  const target =
    enrollment ??
    (await enrollmentRepository.create({
      user: user._id,
      course: course._id,
      status: "PENDING",
      metadata: { courseStatus: "EXIST" },
    }));

  const certificateData = await processCertificateGeneration({ enrollment: target, user, course, issueDate });

  // The render-data snapshot is stored on issuance (Certificate doc), so the
  // certificate is immediately viewable/downloadable (generated on demand).
  await enrollmentRepository.updateById(target._id, {
    jobId: certificateData.jobId,
    issuedAt: certificateData.issuedAt,
    certificateUniqueId: certificateData.certificateUniqueId,
    certificateUrl: certificateData.certificateUrl,
    certificateStatus: "completed",
    status: "APPROVED",
  });

  return { skipped: false, certificateUniqueId: certificateData.certificateUniqueId };
}

// Issue a guest certificate (person without an account). The guest's own _id
// becomes the certificate's certificationId/jobId, so /verify/<id> works.
// issueDate (unix seconds) optionally back/forward-dates the certificate.
export async function issueForGuest(data, course, actor, { issueDate = null } = {}) {
  const guestRepository = await guestCertificatesRepository();
  const alreadyIssued = await guestRepository.findOne({
    nationalId: data.nationalId,
    course: course._id,
    certificateStatus: "completed",
  });
  if (alreadyIssued) {
    return { skipped: true, reason: "گواهی مهمان قبلاً صادر شده است." };
  }

  const guest = await guestRepository.create({
    fullName: `${data.firstName} ${data.lastName}`,
    nationalId: data.nationalId,
    gender: data.gender,
    course: course._id,
    issuedBy: actor.id,
    certificateStatus: "pending",
  });

  const user = {
    gender: data.gender,
    firstName: data.firstName,
    lastName: data.lastName,
    nationalId: data.nationalId,
  };

  const certificateData = await processCertificateGeneration({
    enrollment: null,
    user,
    course,
    guestCertificate: guest,
    issueDate,
  });

  // Snapshot stored on issuance -> immediately viewable (rendered on demand).
  await guestRepository.updateById(guest._id, {
    jobId: certificateData.jobId,
    issuedAt: certificateData.issuedAt,
    certificateNumber: certificateData.certificateUniqueId,
    certificateUrl: certificateData.certificateUrl,
    certificateStatus: "completed",
  });

  return { skipped: false, certificateUniqueId: certificateData.certificateUniqueId, guestId: guest._id };
}
