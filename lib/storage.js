// Local filesystem object storage for the standalone demo.
//
// This branch has no object-storage service (no Alarik/S3). Uploads are
// written to disk and served back through Next.js:
//   - local dev: .data/uploads/<bucket>/<objectName>
//   - Vercel:    os.tmpdir()/govahyar-storage (ephemeral, per instance)
//
// The exported names match the previous S3 helper so callers and tests do not
// need to change. The seeded demo images are still committed in public/demo-files
// and served from there (lib/demoAssets.js).

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

function storageRoot() {
  if (process.env.LOCAL_STORAGE_DIR) {
    return path.resolve(process.env.LOCAL_STORAGE_DIR);
  }
  if (process.env.VERCEL) {
    return path.join(os.tmpdir(), "govahyar-storage");
  }
  return path.join(process.cwd(), ".data", "uploads");
}

function resolveObjectPath(bucket, objectName) {
  const root = storageRoot();
  const target = path.resolve(root, String(bucket), String(objectName));
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error("Invalid storage path.");
  }
  return target;
}

/** Same-origin URL that streams the stored object through Next.js. */
export function storedObjectUrl(bucket, objectName) {
  const encoded = String(objectName)
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
  return `/api/storage/${encodeURIComponent(String(bucket))}/${encoded}`;
}

/** Creates the bucket directory if it does not exist yet. */
export async function ensureBucket(bucket) {
  await fs.mkdir(path.join(storageRoot(), String(bucket)), { recursive: true });
}

export async function putBuffer({ bucket, objectName, buffer }) {
  const target = resolveObjectPath(bucket, objectName);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, buffer);
}

/** Downloads a stored object fully into a Buffer. */
export async function getObjectBuffer({ bucket, objectName }) {
  return fs.readFile(resolveObjectPath(bucket, objectName));
}

/** Returns the stored object bytes, or null when it does not exist. */
export async function readStoredObject({ bucket, objectName }) {
  try {
    return await getObjectBuffer({ bucket, objectName });
  } catch {
    return null;
  }
}

export async function deleteObject({ bucket, objectName }) {
  try {
    await fs.unlink(resolveObjectPath(bucket, objectName));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

/** Local URLs do not expire; kept async to match the previous storage API. */
export async function getPresignedUrl({ bucket, objectName }) {
  return storedObjectUrl(bucket, objectName);
}
