/** Explicit capability checks. Unsupported work returns a typed error, never placeholder bytes. */

import { BridgeError } from "@figbridge/shared";

export const EXPORT_FORMATS = ["json", "png", "jpg", "svg", "pdf"] as const;
export type PluginExportFormat = (typeof EXPORT_FORMATS)[number];

export function isPluginExportFormat(value: string): value is PluginExportFormat {
  return (EXPORT_FORMATS as readonly string[]).includes(value);
}

export function assertExportFormat(format: string): asserts format is PluginExportFormat {
  if (!isPluginExportFormat(format)) {
    throw new BridgeError(
      "UNSUPPORTED_FORMAT",
      `Export format "${format}" is not supported by FigBridge v1.`,
      {
        details: { format, supported: [...EXPORT_FORMATS] },
      },
    );
  }
}

/**
 * A node is exportable when it is a scene or page node whose ExportMixin is
 * available. The document root is never exportable.
 */
export function assertExportableNode(
  node: BaseNode,
  format: PluginExportFormat,
): asserts node is SceneNode | PageNode {
  if (node.type === "DOCUMENT") {
    throw new BridgeError("UNSUPPORTED_NODE", "The document root cannot be exported.", {
      details: { nodeId: node.id, format },
    });
  }

  const candidate = node as unknown as { exportAsync?: unknown };
  if (typeof candidate.exportAsync !== "function") {
    throw new BridgeError("UNSUPPORTED_NODE", `Node type ${node.type} does not support export.`, {
      details: { nodeId: node.id, nodeType: node.type, format },
    });
  }
}
