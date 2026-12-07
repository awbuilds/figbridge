import { BridgeError } from "@figbridge/shared";
import type { ExportPayload, Job } from "@figbridge/shared";
import { DEFAULT_PNG_SCALE } from "@figbridge/shared";
import { slugFileName } from "../util/names";
import { utf8Encode } from "../util/utf8";
import { assertExportableNode, assertExportFormat } from "../export/capabilities";
import { loadForRead, resolveNode } from "./nodes";
import type { JobArtifacts, JobContext, JobOutcome } from "./types";

const MIME_BY_FORMAT: Record<"png" | "jpg" | "svg" | "pdf", string> = {
  png: "image/png",
  jpg: "image/jpeg",
  svg: "image/svg+xml",
  pdf: "application/pdf",
};

const EXTENSION_BY_FORMAT: Record<"png" | "jpg" | "svg" | "pdf", string> = {
  png: "png",
  jpg: "jpg",
  svg: "svg",
  pdf: "pdf",
};

function clampScale(scale: number | undefined): number {
  if (scale === undefined) return DEFAULT_PNG_SCALE;
  return Math.min(4, Math.max(0.1, scale));
}

export async function runNodeExport(
  job: Extract<Job, { type: "node.export" }>,
  context: JobContext,
  artifacts: JobArtifacts,
): Promise<JobOutcome> {
  assertExportFormat(job.format);

  const node = await resolveNode(context.env, job.nodeId);
  await loadForRead(node);
  assertExportableNode(node, job.format);

  const format = job.format;
  const scale = format === "png" || format === "jpg" ? clampScale(job.scale) : undefined;

  let bytes: Uint8Array;
  try {
    switch (format) {
      case "png":
        bytes = await node.exportAsync({
          format: "PNG",
          constraint: { type: "SCALE", value: scale ?? DEFAULT_PNG_SCALE },
        });
        break;
      case "jpg":
        bytes = await node.exportAsync({
          format: "JPG",
          constraint: { type: "SCALE", value: scale ?? DEFAULT_PNG_SCALE },
        });
        break;
      case "svg": {
        const svg = await node.exportAsync({
          format: "SVG_STRING",
          ...(job.svgOutlineText === undefined ? {} : { svgOutlineText: job.svgOutlineText }),
          ...(job.contentsOnly === undefined ? {} : { contentsOnly: job.contentsOnly }),
        });
        bytes = utf8Encode(svg);
        break;
      }
      case "pdf":
        bytes = await node.exportAsync({
          format: "PDF",
          ...(job.contentsOnly === undefined ? {} : { contentsOnly: job.contentsOnly }),
        });
        break;
    }
  } catch (error) {
    throw new BridgeError(
      "EXPORT_FAILED",
      `Figma could not export "${node.name}" (${node.id}) as ${format}.`,
      {
        details: { nodeId: node.id, nodeType: node.type, format },
        cause: error,
      },
    );
  }

  const baseName = slugFileName(node.name, "node");
  await artifacts.add({
    id: "export",
    name: `${baseName}.${EXTENSION_BY_FORMAT[format]}`,
    kind: format,
    mime: MIME_BY_FORMAT[format],
    bytes,
  });

  const payload: ExportPayload = { format };
  if (scale !== undefined) {
    payload.scale = scale;
    if (node.type !== "PAGE") {
      payload.width = Math.round(node.width * scale);
      payload.height = Math.round(node.height * scale);
    }
  } else if (node.type !== "PAGE") {
    payload.width = Math.round(node.width);
    payload.height = Math.round(node.height);
  }

  return { payload, artifacts: artifacts.list() };
}
