import { NextResponse } from "next/server";
import dbConnect from "@/lib/dbConnect";
import { enrollmentsRepository } from "@/lib/db/repositories/enrollments";
import { usersRepository } from "@/lib/db/repositories/users";
import { coursesRepository } from "@/lib/db/repositories/courses";
import { hydrateDeputies, hydrateUsers } from "@/lib/db/hydrate";
import { processCertificateGeneration } from "@/lib/certificateService";
import { RENDER_USER_FIELDS } from "@/lib/certificateRenderData";
import { requireAdmin } from "@/lib/authGuard";
import { certificateGenerationDisabled, DEMO_GENERATION_DISABLED_MESSAGE } from "@/lib/demoCertificates";
import { recordAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCE_TYPES } from "@/lib/audit";

// POST /api/admin/enrollments/bulk
// Bulk-approve or bulk-reject enrollments. Terminal enrollments (already
// APPROVED/REJECTED) are skipped to preserve immutability, and the summary
// reports how many were updated vs. skipped.
export async function POST(request) {
  const { session, error } = await requireAdmin();
  if (error) return error;

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { ids, status } = body || {};
  if (!Array.isArray(ids) || ids.length === 0) {
    return NextResponse.json({ error: "لیست شناسه‌ها خالی است." }, { status: 400 });
  }
  if (status !== "APPROVED" && status !== "REJECTED") {
    return NextResponse.json({ error: "وضعیت نامعتبر است." }, { status: 400 });
  }

  // Vercel demo: bulk approval generates certificates, so it is disabled.
  if (status === "APPROVED" && certificateGenerationDisabled()) {
    return NextResponse.json({ error: DEMO_GENERATION_DISABLED_MESSAGE }, { status: 403 });
  }

  await dbConnect();

  let updated = 0;
  const skipped = [];
  const errors = [];

  for (const rawId of ids) {
    const id = String(rawId);
    try {
      const repository = await enrollmentsRepository();
      const enrollment = await repository.findById(id);
      if (!enrollment) {
        skipped.push({ id, reason: "not_found" });
        continue;
      }

      // Immutability: terminal enrollments cannot be changed again.
      if (
        (enrollment.status === "APPROVED" ||
          enrollment.status === "REJECTED") &&
        enrollment.status !== status
      ) {
        skipped.push({ id, reason: "terminal" });
        continue;
      }
      if (enrollment.status === status) {
        // Already in the target state — nothing to do.
        continue;
      }

      const previousState = {
        status: enrollment.status,
        jobId: enrollment.jobId,
        issuedAt: enrollment.issuedAt,
        certificateUniqueId: enrollment.certificateUniqueId,
        certificateUrl: enrollment.certificateUrl,
        certificateStatus: enrollment.certificateStatus,
      };

      if (status === "APPROVED") {
        const user = await (await usersRepository()).findById(enrollment.user);
        const course = await (await coursesRepository()).findById(enrollment.course);
        if (course) {
          // populate() cannot cross stores; resolve the joins here instead.
          await hydrateUsers(course, ["signatory", "signatory2"], {
            fields: RENDER_USER_FIELDS,
          });
          await hydrateDeputies(course, ["deputy", "signatory.deputy", "signatory2.deputy"]);
        }

        if (!course || !user) {
          skipped.push({ id, reason: "missing_course_or_user" });
          continue;
        }

        const certificateData = await processCertificateGeneration({
          enrollment,
          user,
          course,
        });

        enrollment.jobId = certificateData.jobId;
        enrollment.issuedAt = certificateData.issuedAt;
        enrollment.certificateUniqueId = certificateData.certificateUniqueId;
        enrollment.certificateUrl = certificateData.certificateUrl;
        // Snapshot stored on issuance -> immediately available (rendered on demand).
        enrollment.certificateStatus = "completed";
      }

      const patch = {
        status,
        jobId: enrollment.jobId ?? null,
        issuedAt: enrollment.issuedAt ?? null,
        certificateUniqueId: enrollment.certificateUniqueId ?? null,
        certificateUrl: enrollment.certificateUrl ?? null,
        certificateStatus: enrollment.certificateStatus ?? null,
      };

      try {
        await repository.updateById(enrollment._id, patch);
      } catch (saveError) {
        // Restore the pre-request state so no certificate number / queued
        // worker job is orphaned by a failed persist.
        await repository.updateById(enrollment._id, previousState).catch(() => {});
        throw saveError;
      }
      updated += 1;
    } catch (err) {
      errors.push({ id, reason: err.message || "unknown" });
    }
  }

  const summary = {
    updated,
    skippedCount: skipped.length,
    errorCount: errors.length,
    skipped,
    errors,
  };

  await recordAuditEvent({
    request,
    session,
    action: AUDIT_ACTIONS.ENROLLMENT_BULK,
    resourceType: AUDIT_RESOURCE_TYPES.ENROLLMENT,
    metadata: {
      status,
      updated,
      skippedCount: skipped.length,
      errorCount: errors.length,
      ids: ids.slice(0, 100),
    },
  });

  if (updated > 0 && skipped.length === 0 && errors.length === 0) {
    return NextResponse.json(summary, { status: 200 });
  }
  return NextResponse.json(summary, { status: 207 });
}
