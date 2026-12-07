import {
  BridgeError,
  DEFAULT_EXPORT_FORMATS,
  EXPORT_FORMATS,
  type ExportFormat,
} from "@figbridge/shared";

const FORMAT_SET: ReadonlySet<string> = new Set(EXPORT_FORMATS);

export function isExportFormat(value: string): value is ExportFormat {
  return FORMAT_SET.has(value);
}

export function parseFormatsOption(
  input: string | undefined,
  fallback: ReadonlyArray<ExportFormat> = DEFAULT_EXPORT_FORMATS,
): ExportFormat[] {
  if (input === undefined || input.trim().length === 0) return [...fallback];
  const formats: ExportFormat[] = [];
  for (const entry of input.split(",")) {
    const normalized = entry.trim().toLowerCase();
    if (normalized.length === 0) continue;
    if (!isExportFormat(normalized)) {
      throw new BridgeError(
        "VALIDATION_FAILED",
        `Unknown format "${normalized}". Use: ${EXPORT_FORMATS.join(", ")}.`,
      );
    }
    if (!formats.includes(normalized)) formats.push(normalized);
  }
  if (formats.length === 0) return [...fallback];
  return formats;
}

export function parseAssetStrategy(
  input: string | undefined,
): "images" | "icons" | "all" | undefined {
  if (input === undefined || input.length === 0) return undefined;
  if (input === "images" || input === "icons" || input === "all") return input;
  throw new BridgeError("VALIDATION_FAILED", "--assets must be images, icons or all.");
}
