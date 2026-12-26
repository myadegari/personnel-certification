// Certificate mode for the Vercel demo.
//
// The demo does not generate certificates: the 23 seeded PDFs were rendered
// once and committed under public/certificates/<certificationId>.pdf, and the
// issuance routes are switched off. Set
// DEMO_DISABLE_CERTIFICATE_GENERATION=0 to re-enable the real pipeline (which
// needs the FastAPI certificate service and object storage).

export const DEMO_GENERATION_DISABLED_MESSAGE =
  "تولید گواهی در نسخه نمایشی غیرفعال است. گواهی‌های نمونه از قبل آماده شده‌اند و از صفحه اعتبارسنجی قابل مشاهده‌اند.";

export function certificateGenerationDisabled() {
  return process.env.DEMO_DISABLE_CERTIFICATE_GENERATION !== "0";
}

/** Public URL of a pre-generated certificate PDF. */
export function certificatePdfUrl(certificationId) {
  return `/certificates/${encodeURIComponent(String(certificationId))}.pdf`;
}
