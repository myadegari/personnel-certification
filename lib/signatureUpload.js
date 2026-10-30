import { uploadValidatedFile } from "@/lib/uploadService";

/**
 * Upload (or replace) a user's signature image and link it on the user.
 * Storage + File-record plumbing lives in uploadService; this keeps only
 * the signature-specific key layout and the user.signatureImage link.
 */
export async function uploadUserSignature(
  user,
  file,
  { repository = null, userRepository } = {}
) {
  if (!user) throw new Error("User is required");
  if (!file) throw new Error("File is required");
  // Repository rows have no save(); every caller must pass the users writer.
  if (!userRepository) throw new Error("A users repository is required");

  const base = `${user.personnelNumber}/signature-${user.personnelNumber}`;

  const { fileRecord } = await uploadValidatedFile({
    file,
    bucket: "signature",
    objectNameBase: base,
    userId: user._id,
    repository,
  });

  user.signatureImage = fileRecord._id;
  await userRepository.updateById(user._id, { signatureImage: fileRecord._id });

  return fileRecord;
}
