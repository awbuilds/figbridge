import fs from "node:fs/promises";
import path from "node:path";
import {
  BridgeError,
  EXPORT_ITEM_TIMEOUT_MS,
  MAX_EXPORT_ITEMS,
  NodeSupplementSchema,
  type BridgeErrorPayload,
  type CreateExportRequest,
  type DesignManifest,
  type ExportItemResult,
  type ExportSession,
  type ExportStatus,
  type ManifestItem,
  type NodeSupplement,
} from "@figbridge/shared";
import { readJsonFile, safeJoin, writeFileAtomic } from "@figbridge/shared/node";
import type { CliContext } from "../context.js";
import { errorPayload } from "../errors.js";
import { formatProgressLine } from "../output/progress.js";
import { sleep } from "@figbridge/shared/node";
import { ensureDirectory } from "../util/paths.js";
import { nowIso } from "../util/time.js";
import { renderDesignIndex, type DesignIndexRow } from "./index-md.js";
import {
  createManifest,
  designIndexFilePath,
  loadManifest,
  MANIFEST_FILENAME,
  mergeManifestItem,
  recountManifest,
  reuseFingerprints,
  verifyManifestItem,
  writeManifest,
} from "./manifest.js";
import type { ExportPlan, PlannedScreen } from "./plan.js";
import { collectComponentRefs, materializeScreenBundle } from "./screen.js";

const TERMINAL: ReadonlySet<ExportStatus> = new Set<ExportStatus>([
  "completed",
  "partial",
  "failed",
  "cancelled",
]);
const POLL_INTERVAL_MS = 750;

export interface BatchInput {
  ctx: CliContext;
  plan: ExportPlan;
  outputRoot: string;
  document: { localId: string; name: string };
  profileName?: string;
  resume: boolean;
  force: boolean;
  cancellation?: AbortSignal;
}

export interface BatchResult {
  manifest: DesignManifest;
  manifestPath: string;
  indexPath: string;
  exitCode: number;
  skipped: number;
  sessionId?: string;
  cancelled: boolean;
}

function bundlePath(root: string, dir: string): string {
  return safeJoin(root, ...dir.split("/").filter((segment) => segment.length > 0));
}

/**
 * finalizeScreenBundle records paths relative to the screen directory; the
 * manifest and DESIGN_INDEX use paths relative to the export root.
 */
function prefixBundleFiles(dir: string, files: ManifestItem["files"]): ManifestItem["files"] {
  return files.map((file) => ({ ...file, path: path.posix.join(dir, file.path) }));
}

function isIncompleteBundle(warnings: readonly string[]): boolean {
  return warnings.some(
    (warning) =>
      warning.startsWith("design.json is missing") ||
      warning.startsWith("spec.md could not be generated"),
  );
}

function designPath(files: ManifestItem["files"]): string | undefined {
  return (
    files.find((file) => file.kind === "design")?.path ??
    files.find((file) => file.path.endsWith("design.json"))?.path
  );
}

function pngPath(files: ManifestItem["files"]): string | undefined {
  return (
    files.find((file) => file.kind === "png")?.path ??
    files.find((file) => file.path.endsWith(".png"))?.path
  );
}

async function readBundleComponents(bundleDir: string): Promise<string[]> {
  let design: unknown;
  try {
    design = await readJsonFile<unknown>(path.join(bundleDir, "design.json"));
  } catch {
    design = null;
  }
  let supplement: NodeSupplement | undefined;
  try {
    const raw = await readJsonFile<unknown>(path.join(bundleDir, "supplement.json"));
    const parsed = NodeSupplementSchema.safeParse(raw);
    if (parsed.success) supplement = raw as NodeSupplement;
  } catch {
    supplement = undefined;
  }
  return collectComponentRefs(design, supplement);
}

function rowFor(
  planItem: PlannedScreen,
  status: DesignIndexRow["status"],
  item: ManifestItem | undefined,
  components: string[],
): DesignIndexRow {
  const jsonFile = item === undefined ? undefined : designPath(item.files);
  const previewFile = item === undefined ? undefined : pngPath(item.files);
  return {
    index: planItem.index,
    ...(planItem.categoryIndex === undefined ? {} : { categoryIndex: planItem.categoryIndex }),
    name: planItem.name,
    nodeId: planItem.nodeId,
    pageName: planItem.pageName,
    ...(planItem.category === undefined ? {} : { category: planItem.category }),
    ...(planItem.theme === undefined ? {} : { theme: planItem.theme }),
    ...(planItem.device === undefined ? {} : { device: planItem.device }),
    ...(jsonFile === undefined ? {} : { jsonPath: jsonFile }),
    ...(previewFile === undefined ? {} : { pngPath: previewFile }),
    components,
    status,
  };
}

async function writeIndex(
  root: string,
  document: { localId: string; name: string },
  profile: string | undefined,
  rows: ReadonlyMap<string, DesignIndexRow>,
): Promise<string> {
  const target = designIndexFilePath(root);
  const markdown = renderDesignIndex({
    documentName: document.name,
    documentId: document.localId,
    ...(profile === undefined ? {} : { profile }),
    rows: [...rows.values()],
  });
  await writeFileAtomic(target, markdown, 0o644);
  return target;
}

function failedItem(planItem: PlannedScreen, error: BridgeErrorPayload): ManifestItem {
  return {
    id: planItem.id,
    nodeId: planItem.nodeId,
    name: planItem.name,
    pageId: planItem.pageId,
    pageName: planItem.pageName,
    ...(planItem.category === undefined ? {} : { category: planItem.category }),
    index: planItem.index,
    dir: planItem.dir,
    fingerprint: "0".repeat(64),
    status: "failed",
    files: [],
    error,
  };
}

/**
 * Creates one export session for the whole plan, downloads bundles as items
 * complete, and rewrites the manifest after every item so a crash or Ctrl+C
 * can resume without re-exporting finished screens.
 */
export async function runBatch(input: BatchInput): Promise<BatchResult> {
  const { ctx } = input;
  const root = path.resolve(input.outputRoot);
  await ensureDirectory(root);

  const manifest = createManifest({
    document: input.document,
    outputRoot: root,
    ...(input.profileName === undefined ? {} : { profile: input.profileName }),
    exportedAt: nowIso(),
  });
  const warningSet = new Set<string>();
  const addWarning = (message: string): void => {
    if (warningSet.has(message)) return;
    warningSet.add(message);
    manifest.warnings.push(message);
  };
  for (const warning of input.plan.warnings) addWarning(warning);

  const existing = input.force ? null : await loadManifest(root, addWarning);
  const planById = new Map(input.plan.items.map((item) => [item.id, item]));
  const rows = new Map<string, DesignIndexRow>();

  if (input.plan.items.length > MAX_EXPORT_ITEMS) {
    throw new BridgeError(
      "VALIDATION_FAILED",
      `The plan contains ${input.plan.items.length} screens; the server limit is ${MAX_EXPORT_ITEMS}.`,
      { details: { maxItems: MAX_EXPORT_ITEMS } },
    );
  }

  const skipped = new Map<string, ManifestItem>();
  if (input.resume && existing !== null) {
    for (const planItem of input.plan.items) {
      const previous = existing.items.find((entry) => entry.id === planItem.id);
      if (previous === undefined || previous.status !== "complete") continue;
      const verified = await verifyManifestItem(root, previous);
      if (verified.ok) {
        skipped.set(planItem.id, previous);
      } else {
        addWarning(
          `${planItem.name}: existing files did not match the manifest and will be exported again.`,
        );
      }
    }
  }

  for (const [id, previous] of skipped) {
    const planItem = planById.get(id);
    if (planItem === undefined) continue;
    mergeManifestItem(manifest, previous);
    rows.set(
      id,
      rowFor(
        planItem,
        "skipped",
        previous,
        await readBundleComponents(bundlePath(root, planItem.dir)),
      ),
    );
  }

  const remaining = input.plan.items.filter((planItem) => !skipped.has(planItem.id));
  const manifestPath = path.join(root, MANIFEST_FILENAME);

  if (remaining.length === 0) {
    recountManifest(manifest, skipped.size);
    await writeManifest(root, manifest);
    const indexPath = await writeIndex(root, input.document, input.profileName, rows);
    ctx.out.info(`All ${skipped.size} planned screen(s) are already complete.`);
    return {
      manifest,
      manifestPath,
      indexPath,
      exitCode: 0,
      skipped: skipped.size,
      cancelled: false,
    };
  }

  const fingerprints = input.force ? {} : reuseFingerprints(existing);
  const request: CreateExportRequest = {
    ...(ctx.options.session === undefined ? {} : { sessionId: ctx.options.session }),
    items: remaining.map((planItem) => ({
      id: planItem.id,
      nodeId: planItem.nodeId,
      name: planItem.name,
      pageId: planItem.pageId,
      pageName: planItem.pageName,
      formats: planItem.formats,
      options: planItem.options,
    })),
    ...(Object.keys(fingerprints).length === 0 ? {} : { reuseFingerprints: fingerprints }),
    options: { continueOnError: true, timeoutMs: 120_000 },
  };

  const api = await ctx.api();
  let session: ExportSession = await api.createExport(request);
  const sessionId = session.id;
  ctx.out.progress(
    `Export session ${session.id}: ${remaining.length} screen(s), ${session.progress.total} item(s).`,
  );

  const handled = new Set<string>();
  const failuresByCode: string[] = [];
  let cancelSent = false;
  let pollFailures = 0;
  let lastProgress = "";
  const deadline =
    Date.now() + Math.max(180_000, remaining.length * EXPORT_ITEM_TIMEOUT_MS + 60_000);

  const recordFailure = (planItem: PlannedScreen, item: ExportItemResult): void => {
    const payload: BridgeErrorPayload = item.error ?? {
      code: item.status === "cancelled" ? "JOB_CANCELLED" : "EXPORT_FAILED",
      message:
        item.status === "cancelled"
          ? "The export was cancelled."
          : "The server did not report a reason for the failure.",
      retryable: false,
    };
    const manifestItem = failedItem(planItem, payload);
    mergeManifestItem(manifest, manifestItem);
    if (payload.code !== "JOB_CANCELLED") {
      failuresByCode.push(payload.code);
      manifest.failures.push({
        nodeId: planItem.nodeId,
        name: planItem.name,
        error: payload,
      });
    } else {
      addWarning(`${planItem.name}: cancelled before completion.`);
    }
    rows.set(planItem.id, rowFor(planItem, "failed", manifestItem, []));
  };

  const processItem = async (item: ExportItemResult): Promise<void> => {
    if (handled.has(item.id)) return;
    const planItem = planById.get(item.id);
    if (planItem === undefined) return;
    if (item.status === "queued" || item.status === "running") return;
    handled.add(item.id);

    if (item.status === "failed" || item.status === "cancelled") {
      await fs
        .rm(bundlePath(root, planItem.dir), { recursive: true, force: true })
        .catch(() => undefined);
      recordFailure(planItem, item);
      await writeManifest(root, manifest);
      return;
    }

    if (item.status === "skipped" && item.artifacts.length === 0) {
      const previous = existing?.items.find((entry) => entry.id === item.id);
      if (previous !== undefined && (await verifyManifestItem(root, previous)).ok) {
        mergeManifestItem(manifest, previous);
        rows.set(
          item.id,
          rowFor(
            planItem,
            "skipped",
            previous,
            await readBundleComponents(bundlePath(root, planItem.dir)),
          ),
        );
        await writeManifest(root, manifest);
        return;
      }
      recordFailure(planItem, {
        ...item,
        error: {
          code: "EXPORT_FAILED",
          message: "The server skipped this item without returning any artifacts.",
          retryable: false,
        },
      });
      await writeManifest(root, manifest);
      return;
    }

    if (item.artifacts.length === 0) {
      recordFailure(planItem, {
        ...item,
        error: {
          code: "EXPORT_FAILED",
          message: "The server reported success without returning artifacts.",
          retryable: false,
        },
      });
      await writeManifest(root, manifest);
      return;
    }

    const dir = bundlePath(root, planItem.dir);
    try {
      await fs.rm(dir, { recursive: true, force: true });
      const result = await materializeScreenBundle({
        ctx,
        exportId: sessionId,
        item,
        bundleDir: dir,
        source: "live",
        document: input.document,
        planItem,
        ...(planItem.theme === undefined ? {} : { theme: planItem.theme }),
        ...(planItem.device === undefined ? {} : { device: planItem.device }),
      });
      for (const warning of result.warnings) {
        addWarning(`${planItem.name}: ${warning}`);
      }
      const status = isIncompleteBundle(result.warnings) ? "partial" : "complete";
      const manifestItem: ManifestItem = {
        id: planItem.id,
        nodeId: planItem.nodeId,
        name: planItem.name,
        pageId: planItem.pageId,
        pageName: planItem.pageName,
        ...(planItem.category === undefined ? {} : { category: planItem.category }),
        index: planItem.index,
        dir: planItem.dir,
        fingerprint: result.fingerprint,
        status,
        files: prefixBundleFiles(planItem.dir, result.files),
      };
      mergeManifestItem(manifest, manifestItem);
      rows.set(planItem.id, rowFor(planItem, status, manifestItem, result.components));
      ctx.out.progress(`${planItem.name}: ${status} (${result.files.length} files).`);
    } catch (error) {
      const payload = errorPayload(error);
      failuresByCode.push(payload.code);
      manifest.failures.push({
        nodeId: planItem.nodeId,
        name: planItem.name,
        error: payload,
      });
      const manifestItem = failedItem(planItem, payload);
      mergeManifestItem(manifest, manifestItem);
      rows.set(planItem.id, rowFor(planItem, "failed", manifestItem, []));
      addWarning(`${planItem.name}: ${payload.code}: ${payload.message}`);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
    await writeManifest(root, manifest);
  };

  try {
    while (true) {
      for (const item of session.items) {
        await processItem(item);
      }
      const progressLine = formatProgressLine(
        "Exporting",
        session.progress.completed +
          session.progress.skipped +
          session.progress.failed +
          session.progress.cancelled,
        session.progress.total,
      );
      if (progressLine !== lastProgress) {
        ctx.out.progress(progressLine);
        lastProgress = progressLine;
      }
      if (TERMINAL.has(session.status)) break;

      if (input.cancellation?.aborted === true && !cancelSent) {
        cancelSent = true;
        ctx.out.progress("Cancelling the export session after the current item…");
        try {
          session = await api.cancelExport(sessionId);
        } catch (error) {
          addWarning(`Could not cancel the export session: ${errorPayload(error).message}`);
        }
      }

      if (Date.now() > deadline) {
        try {
          await api.cancelExport(sessionId);
        } catch {
          // The deadline error below is the actionable outcome.
        }
        addWarning(
          "The export did not finish before the batch deadline; remaining items were marked failed.",
        );
        break;
      }

      await sleep(POLL_INTERVAL_MS);
      try {
        session = await api.getExport(sessionId);
        pollFailures = 0;
      } catch (error) {
        const payload = errorPayload(error);
        if (payload.code === "SERVER_UNAVAILABLE" && pollFailures < 3) {
          pollFailures += 1;
          addWarning(
            `Lost contact with the bridge (attempt ${pollFailures}/3): ${payload.message}`,
          );
          await sleep(1_000 * pollFailures);
          continue;
        }
        throw error;
      }
    }
  } finally {
    for (const planItem of input.plan.items) {
      if (handled.has(planItem.id) || skipped.has(planItem.id)) continue;
      if (manifest.items.some((entry) => entry.id === planItem.id)) continue;
      const payload: BridgeErrorPayload = {
        code: session.status === "cancelled" ? "JOB_CANCELLED" : "EXPORT_FAILED",
        message:
          session.status === "cancelled"
            ? "The export was cancelled before this item completed."
            : "The export session ended before this item completed.",
        retryable: false,
      };
      const manifestItem = failedItem(planItem, payload);
      mergeManifestItem(manifest, manifestItem);
      if (payload.code !== "JOB_CANCELLED") {
        failuresByCode.push(payload.code);
        manifest.failures.push({
          nodeId: planItem.nodeId,
          name: planItem.name,
          error: payload,
        });
      }
      rows.set(planItem.id, rowFor(planItem, "failed", manifestItem, []));
    }
    recountManifest(manifest, skipped.size);
    await writeManifest(root, manifest);
  }

  const indexPath = await writeIndex(root, input.document, input.profileName, rows);
  const cancelled = cancelSent || session.status === "cancelled";
  let exitCode = 0;
  if (cancelled) {
    exitCode = 7;
  } else if (manifest.failures.length > 0) {
    exitCode = failuresByCode.every((code) => code === "PLUGIN_OFFLINE") ? 4 : 1;
  } else if (manifest.counts.partial > 0) {
    exitCode = 1;
  }

  return {
    manifest,
    manifestPath,
    indexPath,
    exitCode,
    skipped: skipped.size,
    sessionId,
    cancelled,
  };
}
