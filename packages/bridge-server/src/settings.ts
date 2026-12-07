import {
  DEFAULT_PNG_SCALE,
  type ExportOptions,
  type JobParams,
  type RasterFormat,
} from "@figbridge/shared";
import { settingsKey } from "@figbridge/shared/node";

/** Stable cache key for design/supplement exports. */
export function designSettingsKey(options: ExportOptions): string {
  return settingsKey({
    includeSupplement: options.includeSupplement ?? true,
    includeStyles: options.includeStyles === true,
    includeVariables: options.includeVariables === true,
    includePrototype: options.includePrototype === true,
  });
}

/** Stable cache key for one format, matching the options that affect its bytes. */
export function formatSettingsKey(
  format: Exclude<RasterFormat, never>,
  options: ExportOptions,
): string {
  switch (format) {
    case "png":
      return settingsKey({ scale: options.pngScale ?? DEFAULT_PNG_SCALE });
    case "jpg":
      // Figma's Plugin API exposes no JPG quality control; do not key on a no-op.
      return settingsKey({ scale: options.pngScale ?? DEFAULT_PNG_SCALE });
    case "svg":
      return settingsKey({ outlineText: options.svgOutlineText === true });
    case "pdf":
      return settingsKey({});
  }
}

export function designParams(nodeId: string, options: ExportOptions): JobParams {
  return {
    type: "node.design",
    nodeId,
    includeSupplement: options.includeSupplement ?? true,
    ...(options.includeStyles === true ? { includeStyles: true } : {}),
    ...(options.includeVariables === true ? { includeVariables: true } : {}),
    ...(options.includePrototype === true ? { includePrototype: true } : {}),
  };
}

export function exportParams(
  nodeId: string,
  format: RasterFormat,
  options: ExportOptions,
): JobParams {
  return {
    type: "node.export",
    nodeId,
    format,
    ...(format === "png" || format === "jpg"
      ? { scale: options.pngScale ?? DEFAULT_PNG_SCALE }
      : {}),
    ...(format === "svg" ? { svgOutlineText: options.svgOutlineText === true } : {}),
  };
}
