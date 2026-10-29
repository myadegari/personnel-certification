// Certificate repository — append-only render-data snapshots.
//
// Tier 1, plus `findByCertificationId()` because the public verify path looks
// certificates up by that key often enough to deserve a name.

import Certificate from "@/models/Certificate";
import { defineRepository } from "@/lib/db/repository";

const certificates = defineRepository({ model: Certificate, table: "certificates" });

export const mongoCertificates = certificates.mongo;
export const sqliteCertificates = certificates.sqlite;

/** The public key embedded in the QR code (/verify/<certificationId>). */
export async function findByCertificationId(certificationId) {
  return (await certificates.current()).findOne({ certificationId: String(certificationId) });
}

export async function certificatesRepository() {
  return certificates.current();
}
