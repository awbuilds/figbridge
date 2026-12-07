/** Deterministic, header-safe names for artifacts. Figma layer names are untrusted. */

const DEFAULT_FALLBACK = "node";

export function slugFileName(input: string, fallback = DEFAULT_FALLBACK): string {
  const trimmed = input.trim().toLowerCase();
  let slug = "";
  let lastWasDash = false;
  for (const char of trimmed) {
    const isAsciiAlphaNumeric = /[a-z0-9]/.test(char);
    if (isAsciiAlphaNumeric) {
      slug += char;
      lastWasDash = false;
    } else if (!lastWasDash && slug.length > 0) {
      slug += "-";
      lastWasDash = true;
    }
    if (slug.length >= 60) break;
  }
  slug = slug.replace(/-+$/, "");
  return slug.length > 0 ? slug : fallback;
}

export function safeArtifactName(input: string, fallback: string, maxLength = 120): string {
  const dot = input.lastIndexOf(".");
  const hasExtension = dot > 0 && dot < input.length - 1;
  const stem = hasExtension ? input.slice(0, dot) : input;
  const extension = hasExtension
    ? input
        .slice(dot + 1)
        .replace(/[^A-Za-z0-9]/g, "")
        .slice(0, 10)
    : "";
  const slug = slugFileName(stem, fallback);
  const name = extension.length > 0 ? `${slug}.${extension}` : slug;
  return name.slice(0, maxLength);
}

/** Header values must be ASCII and free of control characters. */
export function headerSafeName(input: string, fallback: string, maxLength = 120): string {
  const base = safeArtifactName(input, fallback, maxLength);
  return base.replace(/[^A-Za-z0-9._-]/g, "-");
}

export interface ImageMimeInfo {
  mime: string;
  extension: string;
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[offset + index] !== signature[index]) return false;
  }
  return true;
}

export function sniffImageMime(bytes: Uint8Array): ImageMimeInfo {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) {
    return { mime: "image/png", extension: "png" };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { mime: "image/jpeg", extension: "jpg" };
  }
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
    return { mime: "image/gif", extension: "gif" };
  }
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return { mime: "image/webp", extension: "webp" };
  }
  return { mime: "application/octet-stream", extension: "bin" };
}
