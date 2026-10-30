import { NextResponse } from "next/server";
import mongoose from "mongoose";
import dbConnect from "@/lib/dbConnect";
import { usersRepository } from "@/lib/db/repositories/users";
import { coursesRepository } from "@/lib/db/repositories/courses";
import { hydrateDeputies, hydrateUsers } from "@/lib/db/hydrate";
import { generateUniqueCourseCode } from "@/lib/courseCode";
import { resolveDeputyHead } from "@/lib/deputyAccess";
import { sanitizeUnits, joinUnits, MAX_COURSE_UNITS } from "@/lib/organizingUnits";
import { requireVerified } from "@/lib/authGuard";
import { recordAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCE_TYPES } from "@/lib/audit";

function toObjectIdOrNull(value) {
  const v = typeof value === "string" ? value.trim() : "";
  if (!v || !mongoose.Types.ObjectId.isValid(v)) return null;
  return v;
}

// GET: list the deputy head's own courses (private DEPUTY-visibility only)
export async function GET(request, { params }) {
  const { session, error } = await requireVerified();
  if (error) return error;

  try {
    await dbConnect();
    const access = await resolveDeputyHead(session);
    if (access.error) return access.error;

    const courses = await (
      await coursesRepository()
    ).find(
      { deputy: access.deputy._id, visibility: "DEPUTY" },
      { sort: { date: -1 } }
    );

    await hydrateUsers(courses, ["signatory", "signatory2"], {
      fields: ["firstName", "lastName", "deputy"],
    });
    await hydrateDeputies(courses, ["signatory.deputy", "signatory2.deputy"], {
      fields: ["name", "units"],
    });

    return NextResponse.json(courses);
  } catch (err) {
    console.error("Deputy courses list error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

// POST: create a private course owned by the caller's deputy.
// deputy/visibility are forced server-side; organizingUnits are validated
// against the deputy's own name/units. The deputy head can never create a
// PUBLIC course or touch another deputy.
export async function POST(request) {
  const { session, error } = await requireVerified();
  if (error) return error;

  try {
    await dbConnect();
    const access = await resolveDeputyHead(session);
    if (access.error) return access.error;
    const { deputy } = access;

    const body = await request.json();

    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const date = Number(body?.date);
    const duration = Number(body?.duration);
    if (!name || !Number.isFinite(date) || !Number.isFinite(duration) || duration <= 0) {
      return NextResponse.json(
        { error: "نام، تاریخ و مدت زمان دوره الزامی است." },
        { status: 400 }
      );
    }

    // Signatory defaults to the deputy head themself (mirrors the form's
    // default); still validated below against a real user.
    const signatory = toObjectIdOrNull(body?.signatory) || String(session.user.id);
    const signatoryUser = await (await usersRepository()).findById(signatory);
    if (!signatoryUser) {
      return NextResponse.json({ error: "امضاکننده یافت نشد." }, { status: 400 });
    }

    // Organizing units: the deputy itself and/or up to two of its defined
    // units. Defaults to the deputy's own name when not provided.
    const allowedUnits = new Set([deputy.name, ...(deputy.units || [])]);
    let organizingUnits = [deputy.name];
    if (Array.isArray(body?.organizingUnits) && body.organizingUnits.length > 0) {
      const requested = sanitizeUnits(body.organizingUnits, { max: MAX_COURSE_UNITS });
      if (!requested.length || requested.some((u) => !allowedUnits.has(u))) {
        return NextResponse.json(
          { error: "واحد برگزارکننده باید نام معاونت یا یکی از واحدهای آن باشد." },
          { status: 400 }
        );
      }
      organizingUnits = requested;
    }

    // Second signatory (optional): its units are scoped to signatory 2's OWN
    // deputy (auto-derived from the chosen user), which may differ from the
    // head's deputy.
    const signatory2 = toObjectIdOrNull(body?.signatory2);
    let organizingUnits2 = [];
    let organizingUnit2 = "";
    if (signatory2) {
      const s2 = await (await usersRepository()).findById(signatory2);
      await hydrateDeputies(s2, ["deputy"], { fields: ["name", "units"] });
      if (!s2) {
        return NextResponse.json({ error: "امضاکننده دوم یافت نشد." }, { status: 400 });
      }
      const allowed2 = new Set([s2.deputy?.name, ...(s2.deputy?.units || [])].filter(Boolean));
      const requested2 = Array.isArray(body?.organizingUnits2)
        ? sanitizeUnits(body.organizingUnits2, { max: MAX_COURSE_UNITS })
        : [];
      if (requested2 && requested2.length) {
        if (requested2.some((u) => !allowed2.has(u))) {
          return NextResponse.json(
            { error: "واحد امضاکننده دوم باید نام معاونت او یا یکی از واحدهای آن باشد." },
            { status: 400 }
          );
        }
        organizingUnits2 = requested2;
        organizingUnit2 = joinUnits(requested2);
      }
    }

    const data = {
      name,
      date,
      duration,
      signatory,
      signatory2,
      unitStamp: toObjectIdOrNull(body?.unitStamp),
      unitStamp2: toObjectIdOrNull(body?.unitStamp2),
      deputy: deputy._id,
      organizingUnit: joinUnits(organizingUnits),
      organizingUnits,
      organizingUnit2,
      organizingUnits2,
      visibility: "DEPUTY",
    };
    // The course code is a server-generated unique 5-digit number; retry on
    // a rare duplicate race.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      data.courseCode = await generateUniqueCourseCode();
      try {
        const newCourse = await (await coursesRepository()).create(data);
        await recordAuditEvent({
          request,
          session,
          action: AUDIT_ACTIONS.COURSE_CREATE,
          resourceType: AUDIT_RESOURCE_TYPES.COURSE,
          resourceId: newCourse._id,
          metadata: {
            courseName: newCourse.name,
            courseCode: newCourse.courseCode,
            via: "deputy",
          },
        });
        return NextResponse.json(newCourse, { status: 201 });
      } catch (err) {
        if (err?.code === 11000 && String(err.keyValue?.courseCode || "") === data.courseCode) {
          continue;
        }
        throw err;
      }
    }
    return NextResponse.json({ error: "خطا در تخصیص کد دوره" }, { status: 500 });
  } catch (err) {
    if (err?.name === "ValidationError") {
      return NextResponse.json(
        { error: "داده دوره نامعتبر است.", details: Object.values(err.errors).map((e) => e.message) },
        { status: 400 }
      );
    }
    console.error("Deputy course create error:", err);
    return NextResponse.json({ error: "خطا در ایجاد دوره" }, { status: 500 });
  }
}
