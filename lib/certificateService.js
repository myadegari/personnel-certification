import { certificateGenerationDisabled, DEMO_GENERATION_DISABLED_MESSAGE } from "@/lib/demoCertificates";

// Certificate issuance entry point used by the admin/deputy routes. This
// standalone demo never generates certificates: the 23 sample PDFs are
// pre-rendered in public/certificates/, so every call fails with a clear
// message and the routes turn it into a 403/410 response.
export async function processCertificateGeneration() {
  if (certificateGenerationDisabled()) {
    const error = new Error(DEMO_GENERATION_DISABLED_MESSAGE);
    error.code = "DEMO_GENERATION_DISABLED";
    throw error;
  }
  throw new Error(DEMO_GENERATION_DISABLED_MESSAGE);
}
