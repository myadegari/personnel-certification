// Certificate mode for the standalone demo.
//
// This branch does not generate certificates: the 23 seeded PDFs were rendered
// once and committed under public/certificates/<certificationId>.pdf, and the
// issuance routes are always switched off (the demo has no certificate
// microservice and no object storage). Verification redirects to the static
// PDF instead.

export const DEMO_GENERATION_DISABLED_MESSAGE =
  "تولید گواهی در نسخه نمایشی غیرفعال است. گواهی‌های نمونه از قبل آماده شده‌اند و از صفحه اعتبارسنجی قابل مشاهده‌اند.";

export function certificateGenerationDisabled() {
  return true;
}

/** Public URL of a pre-generated certificate PDF. */
export function certificatePdfUrl(certificationId) {
  return `/certificates/${encodeURIComponent(String(certificationId))}.pdf`;
}
