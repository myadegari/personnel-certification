// File: app/api/auth/reset-password/route.js
import dbConnect from "@/lib/dbConnect";
import { usersRepository } from "@/lib/db/repositories/users";
import crypto from "crypto";
import bcrypt from "bcrypt";
import { recordAuditEvent, AUDIT_ACTIONS, AUDIT_RESOURCE_TYPES } from "@/lib/audit";

function hashCode(code) {
  return crypto.createHash("sha256").update(code).digest("hex");
}

export async function POST(request) {
  await dbConnect();

  try {
    const { token, password } = await request.json();

    if (typeof token !== "string" || !token || !password) {
      return new Response(JSON.stringify({ message: "اطلاعات ناقص است." }), { status: 400 });
    }

    if (typeof password !== "string" || password.length < 8) {
      return new Response(
        JSON.stringify({ message: "رمز عبور باید حداقل ۸ کاراکتر باشد." }),
        { status: 400 }
      );
    }

    // Find the user with a valid, non-expired token (token stored hashed)
    const repository = await usersRepository();
    const user = await repository.findOne({
      resetPasswordToken: hashCode(token),
      resetPasswordExpires: { $gt: Date.now() }, // Check if token is not expired
    });

    if (!user) {
      return new Response(JSON.stringify({ message: "کد بازنشانی نامعتبر یا منقضی شده است." }), { status: 400 });
    }

    // --- Update the password ---
    const hashedPassword = await bcrypt.hash(password, 10);

    // --- Update the password and invalidate the token ---
    await repository.updateById(user._id, {
      password: hashedPassword,
      resetPasswordToken: null,
      resetPasswordExpires: null,
    });

    await recordAuditEvent({
      request,
      actor: { id: user._id, name: `${user.firstName} ${user.lastName}`, role: user.role },
      action: AUDIT_ACTIONS.PASSWORD_RESET,
      resourceType: AUDIT_RESOURCE_TYPES.USER,
      resourceId: user._id,
    });

    return new Response(JSON.stringify({ message: "رمز عبور شما با موفقیت تغییر کرد. اکنون می‌توانید وارد شوید." }), { status: 200 });
  } catch (error) {
    console.error("Reset Password Error:", error);
    return new Response(JSON.stringify({ message: "خطایی در سرور رخ داد." }), { status: 500 });
  }
}
