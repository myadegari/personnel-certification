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

export async function PUT(request, { params }) {
  const { session, error } = await requireAdmin();
  if (error) return error;

  try {
    const { id: enrollmentId } = await params;
    const { status } = await request.json();

    await dbConnect();

    const repository = await enrollmentsRepository();
    const enrollment = await repository.findById(enrollmentId);
    if (!enrollment) {
      return NextResponse.json(
        { error: "Enrollment not found" },
        { status: 404 }
      );
    }

    const previousStatus = enrollment.status;
    // Snapshot for rollback if the final save fails (see below).
    const previousState = {
      status: enrollment.status,
      jobId: enrollment.jobId,
      issuedAt: enrollment.issuedAt,
      certificateUniqueId: enrollment.certificateUniqueId,
      certificateUrl: enrollment.certificateUrl,
      certificateStatus: enrollment.certificateStatus,
    };

    // Enforce immutability: once an enrollment is APPROVED or REJECTED its
    // status is final and can never be changed again (no reopening/rejecting).
    if (
      (previousStatus === "APPROVED" || previousStatus === "REJECTED") &&
      status !== previousStatus
    ) {
      return NextResponse.json(
        { error: "وضعیت نهایی شده و غیرقابل تغییر است." },
        { status: 409 }
      );
    }

    // Vercel demo: approving an enrollment would generate a certificate.
    if (status === "APPROVED" && previousStatus !== "APPROVED" && certificateGenerationDisabled()) {
      return NextResponse.json(
        { error: DEMO_GENERATION_DISABLED_MESSAGE },
        { status: 403 }
      );
    }

    // --- Certificate Generation Logic ---
    if (status === "APPROVED" && previousStatus !== "APPROVED") {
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
        return NextResponse.json(
          { error: "Associated course or user not found" },
          { status: 404 }
        );
      }

      // Call the external service to handle the complex logic
      const certificateData = await processCertificateGeneration({
        enrollment,
        user,
        course,
      });

      // Update enrollment with data returned from the service
      enrollment.jobId = certificateData.jobId;
      enrollment.issuedAt = certificateData.issuedAt;
      enrollment.certificateUniqueId = certificateData.certificateUniqueId;
      enrollment.certificateUrl = certificateData.certificateUrl;
      // The render-data snapshot is stored on issuance, so the certificate is
      // immediately available (the PDF is generated on demand at view time).
      enrollment.certificateStatus = "completed";
    }

    enrollment.status = status;
    const patch = {
      status: enrollment.status,
      jobId: enrollment.jobId ?? null,
      issuedAt: enrollment.issuedAt ?? null,
      certificateUniqueId: enrollment.certificateUniqueId ?? null,
      certificateUrl: enrollment.certificateUrl ?? null,
      certificateStatus: enrollment.certificateStatus ?? null,
    };

    try {
      await repository.updateById(enrollment._id, patch);
    } catch (saveError) {
      // A failed save must not leave the certificate number / queued worker
      // job orphaned: restore the exact pre-request state. The consumed
      // number is intentionally NOT released (IndicatorUsage already
      // recorded it), so it becomes a permanent gap instead of a reuse hazard.
      await repository
        .updateById(enrollment._id, previousState)
        .catch(() => {});
      throw saveError;
    }

    await recordAuditEvent({
      request,
      session,
      action:
        status === "APPROVED"
          ? AUDIT_ACTIONS.ENROLLMENT_APPROVE
          : AUDIT_ACTIONS.ENROLLMENT_REJECT,
      resourceType: AUDIT_RESOURCE_TYPES.ENROLLMENT,
      resourceId: enrollment._id,
      metadata: { status },
    });

    return NextResponse.json(enrollment);
  } catch (error) {
    console.error("Enrollment update error:", error.message);

    // Check for our specific capacity error to return a better status code
    if (error.message.includes("capacity") || error.message.includes("معاونت")) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json(
      { error: "Failed to update enrollment. The operation was rolled back." },
      { status: 500 }
    );
  }
}
