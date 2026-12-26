// app/api/file/[id]/route.js
import { NextResponse } from 'next/server';
import { getServerSession } from "next-auth";
import { authOptions } from "../../auth/[...nextauth]/route";
import { filesRepository } from "@/lib/db/repositories/files";
import { readStoredObject, storedObjectUrl } from '@/lib/storage';
import { localDemoAsset, readLocalDemoAsset } from '@/lib/demoAssets';
import { isStaffRole } from '@/lib/roles';

export const runtime = "nodejs";

const EXPIRY_SECONDS = 7 * 24 * 60 * 60;

export async function GET(request, { params }) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  // Find file and validate ownership
  const repository = await filesRepository();
  const fileRecord = await repository.findById(id);

  if (!fileRecord) {
    return NextResponse.json({ error: "File not found or access denied." }, { status: 404 });
  }

  // Only the owner or a staff user may access a file
  if (
    !isStaffRole(session.user.role) &&
    fileRecord.userId?.toString() !== session.user.id
  ) {
    return NextResponse.json({ error: "File not found or access denied." }, { status: 403 });
  }

  // ?raw=1 streams the bytes same-origin (used by the pdf.js thumbnails).
  const wantsRaw = new URL(request.url).searchParams.get("raw");

  // The seeded signature/stamp images are committed under public/demo-files/.
  const demoAsset = localDemoAsset(fileRecord.objectName);

  if (wantsRaw) {
    let buffer = null;
    if (demoAsset) {
      buffer = readLocalDemoAsset(demoAsset);
    } else {
      buffer = await readStoredObject({
        bucket: fileRecord.bucket,
        objectName: fileRecord.objectName,
      });
    }
    if (!buffer) {
      return NextResponse.json({ error: "File not found." }, { status: 404 });
    }
    const fileName = (demoAsset?.originalName || fileRecord.originalName || "file").replace(/["\r\n]/g, "");
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": demoAsset?.mimeType || fileRecord.mimeType || "application/octet-stream",
        "Content-Disposition": `inline; filename="${fileName}"`,
        "Cache-Control": "private, max-age=300",
      },
    });
  }

  const url = demoAsset
    ? demoAsset.url
    : storedObjectUrl(fileRecord.bucket, fileRecord.objectName);

  return NextResponse.json({
    url,
    expiresAt: new Date(Date.now() + EXPIRY_SECONDS * 1000).toISOString(),
    isRegenerated: true,
  });
}
