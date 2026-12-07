import {
  BridgeError,
  type ExportArtifactInfo,
  type ExportFormat,
  type ExportItemResult,
  type ExportOptions,
  type ExportSession,
  type ExportStatus,
} from "@figbridge/shared";
import { sleep } from "@figbridge/shared/node";
import type { CliContext } from "../context.js";
import { CliBridgeError } from "../errors.js";

const TERMINAL: ReadonlySet<ExportStatus> = new Set<ExportStatus>([
  "completed",
  "partial",
  "failed",
  "cancelled",
]);

export interface SingleExportInput {
  nodeId: string;
  name?: string;
  pageId?: string;
  pageName?: string;
  formats: ExportFormat[];
  options?: ExportOptions;
  itemId?: string;
}

export interface SingleExportResult {
  session: ExportSession;
  item: ExportItemResult;
}

export function payloadError(payload: {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  requestId?: string;
  retryable?: boolean;
}): CliBridgeError {
  return new CliBridgeError(payload.code as CliBridgeError["code"], payload.message, {
    ...(payload.details === undefined ? {} : { details: payload.details }),
    ...(payload.requestId === undefined ? {} : { requestId: payload.requestId }),
    ...(payload.retryable === undefined ? {} : { retryable: payload.retryable }),
  });
}

/** Runs one export item and waits for the session to reach a terminal state. */
export async function runSingleExport(
  ctx: CliContext,
  input: SingleExportInput,
): Promise<SingleExportResult> {
  const api = await ctx.api();
  const itemId = input.itemId ?? "screen";
  let session = await api.createExport({
    ...(ctx.options.session === undefined ? {} : { sessionId: ctx.options.session }),
    items: [
      {
        id: itemId,
        nodeId: input.nodeId,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.pageId === undefined ? {} : { pageId: input.pageId }),
        ...(input.pageName === undefined ? {} : { pageName: input.pageName }),
        formats: input.formats,
        ...(input.options === undefined ? {} : { options: input.options }),
      },
    ],
    options: { continueOnError: true, timeoutMs: 120_000 },
  });
  ctx.out.progress(`Export session ${session.id} started.`);

  const deadline = Date.now() + Math.max(180_000, ctx.options.timeout * 4);
  while (!TERMINAL.has(session.status)) {
    if (Date.now() > deadline) {
      try {
        await api.cancelExport(session.id);
      } catch {
        // The timeout below is the actionable error.
      }
      throw new BridgeError("JOB_TIMEOUT", "The export did not finish in time.", {
        details: { exportId: session.id, nodeId: input.nodeId },
      });
    }
    const running = session.items.find((item) => item.id === itemId);
    if (running !== undefined && running.status === "running") {
      ctx.out.progress(`Exporting ${input.name ?? input.nodeId}…`);
    }
    await sleep(500);
    session = await api.getExport(session.id);
  }

  const item = session.items.find((entry) => entry.id === itemId);
  if (item === undefined) {
    throw new BridgeError(
      "EXPORT_FAILED",
      "The export session did not report the requested item.",
      {
        details: { exportId: session.id, itemId },
      },
    );
  }
  if (item.status === "failed" || item.status === "cancelled") {
    if (item.error !== undefined) throw payloadError(item.error);
    throw new BridgeError(
      item.status === "cancelled" ? "JOB_CANCELLED" : "EXPORT_FAILED",
      `The export for node ${input.nodeId} ${item.status}.`,
      { details: { exportId: session.id, nodeId: input.nodeId } },
    );
  }
  return { session, item };
}

export function findArtifact(
  artifacts: readonly ExportArtifactInfo[],
  format: ExportFormat,
): ExportArtifactInfo | undefined {
  if (format === "json") {
    return artifacts.find((artifact) => artifact.kind === "design");
  }
  if (format === "assets") {
    return artifacts.find((artifact) => artifact.kind === "asset" || artifact.kind === "image");
  }
  return (
    artifacts.find((artifact) => artifact.kind === format) ??
    artifacts.find((artifact) => artifact.format === format)
  );
}
