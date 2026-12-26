// Serves locally stored uploads (signatures, stamps, media) to signed-in users.
// Local filesystem storage replaces object storage on this standalone branch.

import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../auth/[...nextauth]/route";
import { readStoredObject } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
};

function mimeFor(objectName) {
  const ext = objectName.slice(objectName.lastIndexOf(".")).toLowerCase();
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

export async function GET(request, { params }) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { bucket, objectName } = await params;
  const key = Array.isArray(objectName) ? objectName.join("/") : String(objectName || "");
  if (!bucket || !key) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }

  const buffer = await readStoredObject({ bucket, objectName: key });
  if (!buffer) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }

  return new NextResponse(buffer, {
    status: 200,
    headers: {
      "Content-Type": mimeFor(key),
      "Cache-Control": "private, max-age=300",
    },
  });
}
