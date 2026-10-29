import { NextResponse } from "next/server";
import { isValidObjectId } from "mongoose";
import dbConnect from "@/lib/dbConnect";
import { enrollmentsRepository } from "@/lib/db/repositories/enrollments";
import { certificatesRepository } from "@/lib/db/repositories/certificates";
import { guestCertificatesRepository } from "@/lib/db/repositories/guest-certificates";
import { hydrateCourses, hydrateUsers } from "@/lib/db/hydrate";
import { rateLimit } from "@/lib/rateLimit";

/**
 * GET /api/verify/[id]/meta
 * Public JSON companion to the PDF route: resolves a certification id to the
 * human-readable facts a third party needs to authenticate a certificate
 * (holder, course, issue date, number). Applies the same gate as the PDF route
 * — a stored render-data snapshot must exist — so "valid" metadata is never
 * returned for a certificate that cannot be served.
 */
export async function GET(request, { params }) {
  // Same per-IP gate as the PDF route (shared VERIFY_RATE_LIMIT knob).
  const verifyRateLimit =
    Math.max(1, parseInt(process.env.VERIFY_RATE_LIMIT || "30", 10) || 30);
  if (!rateLimit(request, { key: "verify-meta", limit: verifyRateLimit, windowMs: 60 * 1000 })) {
    return NextResponse.json({ error: "تعداد درخواست‌ها بیش از حد مجاز است." }, { status: 429 });
  }

  try {
    await dbConnect();
    const { id: certificationId } = await params;

    if (!certificationId || !isValidObjectId(certificationId)) {
      return NextResponse.json(
        { error: "شناسه گواهی نامعتبر است." },
        { status: 400 }
      );
    }

    // Same gate as the PDF route: a render-data snapshot must exist.
    const certExists = await (await certificatesRepository()).exists({ certificationId });
    if (!certExists) {
      return NextResponse.json(
        { error: "گواهینامه‌ای با این شناسه یافت نشد." },
        { status: 404 }
      );
    }

    // Guest certificates (bulk issuance to persons without an account):
    // the GuestCertificate _id doubles as the certificationId.
    const guest = await (await guestCertificatesRepository()).findById(certificationId, {
      select: "certificateNumber fullName nationalId course issuedAt",
    });
    if (guest) await hydrateCourses(guest, ["course"], { fields: ["name"] });

    if (guest) {
      return NextResponse.json({
        valid: true,
        certificateNumber: guest.certificateNumber || null,
        holder: guest.fullName || null,
        identifier: guest.nationalId || null,
        course: guest.course?.name || null,
        issuedAt: guest.issuedAt || null,
      });
    }

    // Normal user certificates: the Enrollment _id is the certificationId.
    const enrollment = await (await enrollmentsRepository()).findById(certificationId, {
      select: "certificateUniqueId user course issuedAt",
    });
    if (enrollment) {
      await hydrateUsers(enrollment, ["user"], {
        fields: ["firstName", "lastName", "personnelNumber"],
      });
      await hydrateCourses(enrollment, ["course"], { fields: ["name"] });
    }

    if (!enrollment) {
      return NextResponse.json(
        { error: "گواهینامه‌ای با این شناسه یافت نشد." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      valid: true,
      certificateNumber: enrollment.certificateUniqueId || null,
      holder: [enrollment.user?.firstName, enrollment.user?.lastName]
        .filter(Boolean)
        .join(" ") || null,
      identifier: enrollment.user?.personnelNumber || null,
      course: enrollment.course?.name || null,
      issuedAt: enrollment.issuedAt || null,
    });
  } catch (error) {
    console.error("Failed to resolve certificate metadata:", error);
    return NextResponse.json(
      { error: "خطای سرور در اعتبارسنجی گواهینامه." },
      { status: 500 }
    );
  }
}
