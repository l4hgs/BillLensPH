export const ALLOWED_OCR_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

/**
 * Validates that a Supabase Storage path belongs strictly to the authenticated
 * user's folder (`${userId}/...`) and contains no path traversal segments.
 */
export function isOwnedStoragePath(filePath: string, userId: string): boolean {
  if (!filePath || !userId) return false;
  const trimmed = filePath.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("\\")) {
    return false;
  }
  return trimmed.startsWith(`${userId}/`) && trimmed.length > userId.length + 1;
}

/**
 * Inspects decoded leading magic bytes for JPEG, PNG, WebP, or PDF.
 */
function matchesMagicBytes(buf: Buffer, mimeType: string): boolean {
  if (buf.length < 4) return false;

  const normalized = mimeType.toLowerCase();
  if (normalized === "image/jpeg" || normalized === "image/jpg") {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (normalized === "image/png") {
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    );
  }
  if (normalized === "image/webp") {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  if (normalized === "application/pdf") {
    return buf.subarray(0, 4).toString("ascii") === "%PDF";
  }
  return false;
}

/**
 * Validates an inline base64 upload against the MIME allowlist and verifies
 * that its decoded magic bytes match the declared file format.
 */
export function validateUploadedPayload(
  base64Input: string,
  declaredMimeType?: string
): { valid: true; mimeType: string } | { valid: false; error: string } {
  const mimeType = (declaredMimeType || "image/jpeg").trim().toLowerCase();
  if (!ALLOWED_OCR_MIME_TYPES.has(mimeType)) {
    return {
      valid: false,
      error:
        "Unsupported file type. Only JPEG, PNG, WebP images and PDF statements are allowed.",
    };
  }

  const cleaned = base64Input
    .replace(/^data:[^;]+;base64,/, "")
    .replace(/\s+/g, "");
  if (!cleaned) {
    return { valid: false, error: "Uploaded file payload is empty." };
  }

  // Decode only the first 24 base64 characters (18 bytes) for magic-byte check
  const headerSlice = cleaned.slice(0, 24);
  const buf = Buffer.from(headerSlice, "base64");
  if (!matchesMagicBytes(buf, mimeType)) {
    return {
      valid: false,
      error:
        "Uploaded file signature does not match its declared format. Please upload a valid JPEG, PNG, WebP, or PDF file.",
    };
  }

  return {
    valid: true,
    mimeType: mimeType === "image/jpg" ? "image/jpeg" : mimeType,
  };
}
