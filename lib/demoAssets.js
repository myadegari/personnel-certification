// Local fallback for the three demo images (two signatures + the academy seal).
//
// The Vercel demo has no object storage (Alarik), so the seeded File rows keep
// their original bucket/objectName but requests for those objects are served
// from public/demo-files/ instead of a presigned S3 URL. Anything uploaded by
// a visitor still needs real storage; this only covers the committed demo
// assets.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const LOCAL_ASSETS = {
  "demo/signature-3001.png": { file: "signature.png", mimeType: "image/png", originalName: "signature.png" },
  "demo/signature-3002.png": { file: "signature.png", mimeType: "image/png", originalName: "signature.png" },
  "demo/certification-seal.png": { file: "stamp-seal.png", mimeType: "image/png", originalName: "stamp-seal.png" },
};

export function isStorageConfigured() {
  return Boolean(
    process.env.STORAGE_ENDPOINT && process.env.STORAGE_ACCESS_KEY && process.env.STORAGE_SECRET_KEY
  );
}

/** Returns `{ url, file, mimeType, originalName }` for a committed demo asset. */
export function localDemoAsset(objectName) {
  const asset = LOCAL_ASSETS[String(objectName || "")];
  if (!asset) return null;
  return { ...asset, url: `/demo-files/${asset.file}` };
}

export function readLocalDemoAsset(asset) {
  const filePath = path.join(process.cwd(), "public", "demo-files", asset.file);
  return existsSync(filePath) ? readFileSync(filePath) : null;
}
