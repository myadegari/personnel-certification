// File repository — uploads, signatures, stamps and the render snapshots the
// Python service shares (docs §10). Tier 1 only; `metadata` is a JSON column
// and nested filters (metadata.job_id) are compiled to json_extract.

import File from "@/models/File";
import { defineRepository } from "@/lib/db/repository";

const files = defineRepository({ model: File, table: "files" });

export const mongoFiles = files.mongo;
export const sqliteFiles = files.sqlite;

export async function filesRepository() {
  return files.current();
}
