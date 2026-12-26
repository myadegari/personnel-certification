import { NextResponse } from "next/server";
import { DEMO_GENERATION_DISABLED_MESSAGE } from "@/lib/demoCertificates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Legacy certificate status webhook. This standalone demo never generates
// certificates and has no background worker, so every request is refused.
export async function POST() {
  return NextResponse.json({ error: DEMO_GENERATION_DISABLED_MESSAGE }, { status: 410 });
}
