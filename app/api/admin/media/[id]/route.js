import { NextResponse } from "next/server";
import { filesRepository } from "@/lib/db/repositories/files";
import { requireAdmin } from "@/lib/authGuard";
import { findUsage, deleteMediaRecord, PROTECTED_BUCKETS } from "@/lib/media";
import { recordAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCE_TYPES } from "@/lib/audit";

// PATCH: edit media metadata (title / alt)
export async function PATCH(request, { params }) {
  const { session, error } = await requireAdmin();
  if (error) return error;

  try {
    const { id } = await params;
    const body = await request.json();
    const repository = await filesRepository();

    const existing = await repository.findById(id);
    if (!existing) {
      return NextResponse.json({ error: "Media not found" }, { status: 404 });
    }

    // Patch only the fields the request actually carried (a POST-style body).
    const patch = {};
    if (typeof body.title === "string") patch.title = body.title.trim();
    if (typeof body.alt === "string") patch.alt = body.alt.trim();
    const fileDoc = Object.keys(patch).length
      ? await repository.updateById(id, patch)
      : existing;

    await recordAuditEvent({
      request,
      session,
      action: AUDIT_ACTIONS.MEDIA_UPDATE,
      resourceType: AUDIT_RESOURCE_TYPES.MEDIA,
      resourceId: fileDoc._id,
      metadata: { fields: Object.keys(body) },
    });

    return NextResponse.json({ file: fileDoc });
  } catch (err) {
    console.error("Media update error:", err);
    return NextResponse.json({ error: "Failed to update media." }, { status: 500 });
  }
}

// DELETE: guarded removal of a media asset
export async function DELETE(request, { params }) {
  const { session, error } = await requireAdmin();
  if (error) return error;

  try {
    const { id } = await params;
    const fileDoc = await (await filesRepository()).findById(id);
    if (!fileDoc) {
      return NextResponse.json({ error: "Media not found" }, { status: 404 });
    }

    if (PROTECTED_BUCKETS.has(fileDoc.bucket)) {
      return NextResponse.json(
        { error: "گواهی‌های سیستمی قابل حذف نیستند." },
        { status: 403 }
      );
    }

    const usage = await findUsage(id);
    if (usage.length) {
      return NextResponse.json(
        { error: "این فایل در حال استفاده است و قابل حذف نیست.", usage },
        { status: 409 }
      );
    }

    await deleteMediaRecord(fileDoc);

    await recordAuditEvent({
      request,
      session,
      action: AUDIT_ACTIONS.MEDIA_DELETE,
      resourceType: AUDIT_RESOURCE_TYPES.MEDIA,
      resourceId: fileDoc._id,
      metadata: { title: fileDoc.title, bucket: fileDoc.bucket },
    });

    return NextResponse.json({ message: "Media deleted successfully" });
  } catch (err) {
    console.error("Media delete error:", err);
    return NextResponse.json({ error: "Failed to delete media." }, { status: 500 });
  }
}
