import { describe, test, expect, mock, beforeEach } from "bun:test";

/**
 * Characterization tests for lib/signatureUpload.js (a thin wrapper over
 * lib/uploadService.js). `lib/storage` is mocked and the File repository is
 * injected, so no S3 endpoint or database is required — and no model module is
 * mocked (mock.module is process-global in bun).
 *
 * bun:test resolves "@/..." via jsconfig paths, same as the app.
 */

const savedPresign = "https://storage.example.internal/signature/1/signature-1.png?X-Amz=Signature";

const storageMock = {
  ensureBucket: mock(async () => {}),
  putBuffer: mock(async () => {}),
  getPresignedUrl: mock(async () => savedPresign),
};

mock.module("@/lib/storage", () => storageMock);

let rows = [];
const filesRepository = {
  findOne: mock(async (filter) => rows.find((row) => row.objectName === filter.objectName) ?? null),
  create: mock(async (data) => {
    const row = { _id: "new-file-id", ...data };
    rows.push(row);
    return row;
  }),
  updateById: mock(async (id, patch) => {
    const row = rows.find((entry) => entry._id === id);
    Object.assign(row, patch);
    return row;
  }),
};

const usersRepository = {
  updateById: mock(async () => ({})),
};

// Import AFTER the storage mock is registered.
const { uploadUserSignature } = await import("@/lib/signatureUpload");

function makeUser(overrides = {}) {
  return {
    _id: "user-id-1",
    personnelNumber: "123456",
    ...overrides,
  };
}

function makeFile(overrides = {}) {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6]);
  return {
    name: "sig.png",
    type: "image/png",
    size: bytes.length,
    arrayBuffer: async () => bytes.buffer,
    ...overrides,
  };
}

describe("uploadUserSignature", () => {
  beforeEach(() => {
    rows = [];
    storageMock.ensureBucket.mockClear();
    storageMock.putBuffer.mockClear();
    storageMock.getPresignedUrl.mockClear();
    filesRepository.findOne.mockClear();
    filesRepository.create.mockClear();
    filesRepository.updateById.mockClear();
    usersRepository.updateById.mockClear();
  });

  test("uploads to the signature bucket under personnelNumber key and links user", async () => {
    const user = makeUser();
    const file = makeFile();

    const record = await uploadUserSignature(user, file, {
      repository: filesRepository,
      userRepository: usersRepository,
    });

    expect(storageMock.ensureBucket).toHaveBeenCalledWith("signature");
    expect(storageMock.putBuffer).toHaveBeenCalledWith({
      bucket: "signature",
      objectName: "123456/signature-123456.png",
      buffer: expect.any(Uint8Array),
      contentType: "image/png",
    });
    // Presign uses the shared 7-day expiry.
    const call = storageMock.getPresignedUrl.mock.calls[0][0];
    expect(call.bucket).toBe("signature");
    expect(call.objectName).toBe("123456/signature-123456.png");
    expect(call.expiresInSeconds).toBe(7 * 24 * 60 * 60);
    expect(record._id).toBe("new-file-id");
    expect(user.signatureImage).toBe("new-file-id");
    expect(usersRepository.updateById).toHaveBeenCalledWith("user-id-1", {
      signatureImage: "new-file-id",
    });
  });

  test("updates an existing File record instead of creating a duplicate", async () => {
    rows = [
      {
        _id: "existing-file-id",
        objectName: "777/signature-777.png",
        userId: "old-user",
        originalName: "old.png",
        mimeType: "image/jpeg",
        size: 1,
        presignedUrl: "stale",
        expiresAt: new Date(0),
      },
    ];
    const user = makeUser({ personnelNumber: "777" });

    const record = await uploadUserSignature(user, makeFile(), {
      repository: filesRepository,
      userRepository: usersRepository,
    });

    expect(record._id).toBe("existing-file-id");
    expect(record.userId).toBe("user-id-1");
    expect(record.originalName).toBe("sig.png");
    expect(record.presignedUrl).toBe(savedPresign);
    expect(record.mimeType).toBe("image/png");
    expect(filesRepository.create).not.toHaveBeenCalled();
  });

  test("rejects a non-image file with the validator's status", async () => {
    const user = makeUser();

    try {
      await uploadUserSignature(user, makeFile({ type: "application/pdf" }), {
        repository: filesRepository,
        userRepository: usersRepository,
      });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err.status).toBe(415);
      expect(String(err.message)).toContain("JPEG");
    }
    expect(storageMock.putBuffer).not.toHaveBeenCalled();
  });

  test("rejects a file exceeding the 5MB limit", async () => {
    const user = makeUser();
    const big = makeFile({ size: 6 * 1024 * 1024 });

    try {
      await uploadUserSignature(user, big, {
        repository: filesRepository,
        userRepository: usersRepository,
      });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err.status).toBe(413);
    }
    expect(storageMock.putBuffer).not.toHaveBeenCalled();
  });

  test("requires user and file", async () => {
    try {
      await uploadUserSignature(null, makeFile(), { repository: filesRepository });
      throw new Error("should have thrown");
    } catch (err) {
      expect(String(err.message)).toContain("User is required");
    }
    try {
      await uploadUserSignature(makeUser(), null, { repository: filesRepository });
      throw new Error("should have thrown");
    } catch (err) {
      expect(String(err.message)).toContain("File is required");
    }
  });

  test("refuses to run without a users writer", async () => {
    await expect(
      uploadUserSignature(makeUser(), makeFile(), { repository: filesRepository })
    ).rejects.toThrow("A users repository is required");
    expect(storageMock.putBuffer).not.toHaveBeenCalled();
  });
});
