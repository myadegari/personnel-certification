import bcrypt from "bcrypt";
import { disconnectDb } from "../lib/dbConnect.js";
import { closeSqlite } from "../lib/db/sqlite-client.js";
import { allSqlite } from "../lib/db/repositories/registry.js";
import { usersRepository } from "../lib/db/repositories/users.js";

function required(name) {
  const value = process.env[name]?.trim();
  return value || null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Works on either backend: the repository resolves Mongo or SQLite, and the
// retries cover a database that is still starting (the demo's SQLite file needs
// no waiting, but a Mongo deployment did).
async function readyRepository({ attempts = 10, delayMs = 3000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const repository = await usersRepository();
      await repository.count();
      return repository;
    } catch (error) {
      lastError = error;
      if (!allSqlite()) {
        console.warn(
          `Database not ready (attempt ${attempt}/${attempts}): ${error.message || error}`
        );
      }
      if (attempt < attempts) {
        await sleep(delayMs);
      }
    }
  }
  throw lastError;
}

async function main() {
  const personnelNumber = required("SUPERADMIN_PERSONNEL_NUMBER");
  const firstName = required("SUPERADMIN_FIRST_NAME");
  const lastName = required("SUPERADMIN_LAST_NAME");
  const email = required("SUPERADMIN_EMAIL");
  const nationalId = required("SUPERADMIN_NATIONAL_ID");
  const gender = required("SUPERADMIN_GENDER");
  const password = required("SUPERADMIN_PASSWORD");

  if (!personnelNumber || !firstName || !lastName || !email || !nationalId || !gender || !password) {
    console.warn(
      "Skipping superadmin seed: SUPERADMIN_* environment variables are not fully configured."
    );
    return;
  }

  if (password.length < 8) {
    throw new Error("SUPERADMIN_PASSWORD must be at least 8 characters.");
  }
  if (!["Male", "Female"].includes(gender)) {
    throw new Error("SUPERADMIN_GENDER must be Male or Female.");
  }

  const users = await readyRepository();

  const hashedPassword = await bcrypt.hash(password, 10);
  const existing = await users.findOne({ personnelNumber });

  if (existing) {
    await users.updateById(existing._id, {
      firstName,
      lastName,
      email,
      nationalId,
      gender,
      role: "SUPERADMIN",
      status: "VERIFIED",
      password: hashedPassword,
    });
    console.log(`Superadmin updated: ${personnelNumber}`);
    return;
  }

  await users.create({
    personnelNumber,
    firstName,
    lastName,
    email,
    nationalId,
    gender,
    password: hashedPassword,
    role: "SUPERADMIN",
    status: "VERIFIED",
  });

  console.log(`Superadmin created: ${personnelNumber}`);
}

main()
  .catch((error) => {
    console.error(`Superadmin seed failed: ${error.message || error}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDb();
    closeSqlite();
  });
