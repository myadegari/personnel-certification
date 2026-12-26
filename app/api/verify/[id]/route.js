import { NextResponse } from "next/server";
import { findByCertificationId } from "@/lib/db/repositories/certificates";
import { certificatePdfUrl } from "@/lib/demoCertificates";
import { rateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Per-IP cap on public verification lookups.
const VERIFY_RATE_LIMIT =
  Math.max(1, parseInt(process.env.VERIFY_RATE_LIMIT || "30", 10) || 30);

// Public endpoint: resolves a certification id and serves its pre-generated
// certificate PDF. The PDFs were rendered once and committed to
// public/certificates/<id>.pdf; nothing is generated at request time, so the
// deploy needs no certificate service and no object storage.
export async function GET(request, { params }) {
  if (!rateLimit(request, { key: "verify", limit: VERIFY_RATE_LIMIT, windowMs: 60 * 1000 })) {
    return new NextResponse("Too many requests", { status: 429 });
  }

  try {
    const { id: certificationId } = await params;

    if (!certificationId) {
      return new NextResponse("Missing certification ID", { status: 400 });
    }

    const cert = await findByCertificationId(certificationId);
    if (!cert) {
      return new NextResponse("Certificate not found", { status: 404 });
    }

    // Static file in public/ — Vercel serves it from the CDN. fetch() in the
    // verify page follows the redirect and reads the PDF as a blob.
    return NextResponse.redirect(
      new URL(certificatePdfUrl(certificationId), request.url),
      307
    );
  } catch (error) {
    console.error("Failed to resolve certificate:", error);
    return new NextResponse("Could not load certificate.", { status: 500 });
  }
}
