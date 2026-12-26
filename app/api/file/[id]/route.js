// app/api/file/[id]/route.js
import { NextResponse } from 'next/server';
import { getServerSession } from "next-auth";
import { authOptions } from "../../auth/[...nextauth]/route";
import { filesRepository } from "@/lib/db/repositories/files";
import { getPresignedUrl, getObjectBuffer } from '@/lib/storage';
import { isStorageConfigured, localDemoAsset, readLocalDemoAsset } from '@/lib/demoAssets';
import { isStaffRole } from '@/lib/roles';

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

  // ?raw=1 streams the bytes same-origin (used by the pdf.js thumbnails —
  // fetching the cross-origin presigned URL would need storage CORS and
  // would taint the canvas).
  const wantsRaw = new URL(request.url).searchParams.get("raw");

  // Vercel demo (no object storage): the seeded signature/stamp images are
  // served from public/demo-files/.
  if (!isStorageConfigured()) {
    const asset = localDemoAsset(fileRecord.objectName);
    if (!asset) {
      return NextResponse.json({ error: "File not available in the demo." }, { status: 404 });
    }
    if (wantsRaw) {
      const buffer = readLocalDemoAsset(asset);
      if (!buffer) {
        return NextResponse.json({ error: "File not available in the demo." }, { status: 404 });
      }
      return new NextResponse(buffer, {
        status: 200,
        headers: {
          "Content-Type": asset.mimeType,
          "Content-Disposition": `inline; filename="${asset.originalName}"`,
          "Cache-Control": "public, max-age=300",
        },
      });
    }
    return NextResponse.json({
      url: asset.url,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      isRegenerated: false,
    });
  }
  if (wantsRaw) {
    try {
      const buffer = await getObjectBuffer({
        bucket: fileRecord.bucket,
        objectName: fileRecord.objectName,
      });
      return new NextResponse(buffer, {
        status: 200,
        headers: {
          "Content-Type": fileRecord.mimeType || "application/octet-stream",
          "Content-Disposition": `inline; filename="${(fileRecord.originalName || "file").replace(/["\r\n]/g, "")}"`,
          "Cache-Control": "private, max-age=300",
        },
      });
    } catch (error) {
      console.error("Failed to stream file:", error);
      return NextResponse.json({ error: "Could not retrieve file." }, { status: 500 });
    }
  }

  // Always regenerate a fresh, browser-facing (public-signed) presigned URL.
  // Stored URLs may have been signed against the internal host and would fail
  // signature validation in the browser.
  const expirySeconds = 7 * 24 * 60 * 60;
  let newPresignedUrl;
  try {
    newPresignedUrl = await getPresignedUrl({
      bucket: fileRecord.bucket,
      objectName: fileRecord.objectName,
      expiresInSeconds: expirySeconds,
    });
  } catch (error) {
    console.error("Failed to generate presigned URL:", error);
    return NextResponse.json({ error: "Could not generate access link." }, { status: 500 });
  }

  const newExpiresAt = new Date(Date.now() + expirySeconds * 1000);

  fileRecord.presignedUrl = newPresignedUrl;
  fileRecord.expiresAt = newExpiresAt;
  await repository.updateById(fileRecord._id, {
    presignedUrl: newPresignedUrl,
    expiresAt: newExpiresAt,
  });

  return NextResponse.json({
    url: newPresignedUrl,
    expiresAt: newExpiresAt.toISOString(),
    isRegenerated: true,
  });
}