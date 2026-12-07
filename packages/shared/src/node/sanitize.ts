import path from "node:path";
import { BridgeError } from "../errors.js";

const WINDOWS_RESERVED = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

export function assertSafeSegment(segment: string): void {
  if (segment.length === 0) {
    throw new BridgeError("PATH_UNSAFE", "Empty path segment.");
  }
  if (segment.includes("\u0000") || segment === "." || segment === "..") {
    throw new BridgeError("PATH_UNSAFE", "Unsafe path segment.", { details: { segment } });
  }
  if (segment.includes("/") || segment.includes("\\")) {
    throw new BridgeError("PATH_UNSAFE", "Path segment must not contain separators.", {
      details: { segment },
    });
  }
}

export function safeJoin(root: string, ...segments: string[]): string {
  const resolvedRoot = path.resolve(root);
  for (const segment of segments) {
    assertSafeSegment(segment);
  }
  const target = path.resolve(resolvedRoot, ...segments);
  if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) {
    throw new BridgeError("PATH_UNSAFE", "Resolved path escaped the allowed root.", {
      details: { root: resolvedRoot, target },
    });
  }
  return target;
}

export function isWithinRoot(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  return (
    resolvedCandidate === resolvedRoot || resolvedCandidate.startsWith(resolvedRoot + path.sep)
  );
}

export function sanitizeFilename(
  input: string,
  options: { fallback?: string; maxLength?: number } = {},
): string {
  const fallback = options.fallback ?? "untitled";
  const maxLength = options.maxLength ?? 80;
  const cleaned = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\p{Cc}/gu, "")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+/, "")
    .replace(/[.\s]+$/, "")
    .slice(0, maxLength)
    .trim();

  let result = cleaned || fallback;
  const stem = result.replace(/\.[^.]*$/, "").toUpperCase();
  if (WINDOWS_RESERVED.has(stem)) {
    result = `_${result}`;
  }
  return result;
}

export function slugify(
  input: string,
  options: { fallback?: string; maxLength?: number } = {},
): string {
  const fallback = options.fallback ?? "item";
  const maxLength = options.maxLength ?? 60;
  const slug = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .replace(/-$/, "")
    .slice(0, maxLength)
    .replace(/-$/, "");
  return slug || fallback;
}

/**
 * Builds a stable, collision-resistant directory name for a screen:
 * `03-home--3-106` (index, slug, sanitized node id).
 */
export function screenDirectoryName(index: number, name: string, nodeId: string): string {
  const number = String(index).padStart(2, "0");
  const slug = slugify(name, { fallback: "screen" });
  const node = sanitizeFilename(nodeId.replace(/[:;]/g, "-"), { fallback: "node", maxLength: 48 });
  return `${number}-${slug}--${node}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const precision = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(precision)} ${units[unit]}`;
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry === undefined) continue;
      sorted[key] = sortValue(entry);
    }
    return sorted;
  }
  return value;
}

export function settingsKey(settings: Record<string, unknown>): string {
  return stableStringify(settings);
}
