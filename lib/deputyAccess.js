import { NextResponse } from "next/server";
import { usersRepository } from "@/lib/db/repositories/users";
import { deputiesRepository, asDeputy } from "@/lib/db/repositories/deputies";
import { ROLES } from "@/lib/roles";

/**
 * Resolves the caller (must be DEPUTY_HEAD) and their headed deputy.
 * Returns { user, deputy } or { error: NextResponse }.
 */
export async function resolveDeputyHead(session) {
  if (session.user.role !== ROLES.DEPUTY_HEAD) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  const user = await (await usersRepository()).findById(session.user.id);
  if (!user?.headedDeputy) {
    return {
      error: NextResponse.json(
        { error: "برای شما معاونتی تعیین نشده است." },
        { status: 403 }
      ),
    };
  }
  const repository = await deputiesRepository();
  const deputy = asDeputy(await repository.findById(user.headedDeputy));
  if (!deputy) {
    return {
      error: NextResponse.json({ error: "معاونت شما یافت نشد." }, { status: 403 }),
    };
  }
  return { user, deputy };
}
