import { randomBytes } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import {
  BridgeError,
  toBridgeErrorPayload,
  type ArtifactKind,
  type BridgeErrorPayload,
  type CreateExportRequestInput,
  type ExportArtifactInfo,
  type ExportItemResult,
  type ExportItemSpecInput,
  type ExportOptions,
  type ExportProgress,
  type ExportSession,
  type JobParams,
  type NodeSummary,
  type RasterFormat,
} from "@figbridge/shared";
import { nowIso, sanitizeFilename, settingsKey } from "@figbridge/shared/node";
import { designParams, designSettingsKey, exportParams, formatSettingsKey } from "./settings.js";
import type { ArtifactCache, CacheHit, StoredArtifact } from "./cache.js";
import type { JobExecution, JobRunnerContext } from "./jobs.js";
import { runJob } from "./jobs.js";
import type { QueuedArtifact } from "./queue.js";
import type { SessionRecord } from "./state.js";

const TERMINAL_STATUSES = new Set(["completed", "partial", "failed", "cancelled"]);
const MAX_RETAINED_SESSIONS = 200;

interface FormatMeta {
  mime: string;
  ext: string;
  kind: ArtifactKind;
}

const RASTER_META: Record<RasterFormat, FormatMeta> = {
  png: { mime: "image/png", ext: "png", kind: "png" },
  jpg: { mime: "image/jpeg", ext: "jpg", kind: "jpg" },
  svg: { mime: "image/svg+xml", ext: "svg", kind: "svg" },
  pdf: { mime: "application/pdf", ext: "pdf", kind: "pdf" },
};

const DESIGN_FORMAT = "json";
const SUPPLEMENT_FORMAT = "supplement";
const ASSET_FORMAT = "asset";

export interface ExportManagerDeps {
  cache: ArtifactCache;
  runner: JobRunnerContext;
  log: FastifyBaseLogger;
  exportItemTimeoutMs: number;
}

export interface ExportArtifactDownload {
  artifact: StoredArtifact;
  info: ExportArtifactInfo;
}

interface ActiveExport {
  session: ExportSession;
  pluginSession: SessionRecord;
  specs: Map<string, ExportItemSpecInput>;
  reuse: Record<string, string>;
  cancelled: boolean;
  runningJobId?: string;
  timeoutMs: number;
  continueOnError: boolean;
  promise: Promise<void> | null;
}

/**
 * Sequential export orchestration: design first (for the fingerprint), then the
 * requested formats, with fingerprint-based reuse of cached artifacts.
 */
export class ExportManager {
  private readonly sessions = new Map<string, ExportSession>();
  private readonly active = new Map<string, ActiveExport>();

  constructor(private readonly deps: ExportManagerDeps) {}

  async restore(): Promise<void> {
    for (const documentId of await this.deps.cache.listDocumentIds()) {
      for (const stored of (await this.deps.cache.listExportSessions(documentId)).slice(
        0,
        MAX_RETAINED_SESSIONS,
      )) {
        let session = stored;
        if (!TERMINAL_STATUSES.has(session.status)) {
          session = this.markRestarted(session);
          try {
            await this.deps.cache.writeExportSession(session);
          } catch (error) {
            this.deps.log.warn(
              { exportId: session.id, error: error instanceof Error ? error.message : "unknown" },
              "Could not persist the restarted export session.",
            );
          }
        }
        this.sessions.set(session.id, session);
      }
    }
  }

  async create(
    request: CreateExportRequestInput,
    pluginSession: SessionRecord,
  ): Promise<ExportSession> {
    if (request.documentId !== undefined && request.documentId !== pluginSession.documentId) {
      throw new BridgeError(
        "BAD_REQUEST",
        "The export document does not match the plugin session.",
        {
          details: { requested: request.documentId, sessionDocument: pluginSession.documentId },
        },
      );
    }

    const specs = new Map<string, ExportItemSpecInput>();
    const items: ExportItemResult[] = [];
    request.items.forEach((spec, index) => {
      const id = spec.id ?? `item-${index + 1}`;
      if (specs.has(id)) {
        throw new BridgeError("BAD_REQUEST", "Export item ids must be unique.", {
          details: { id },
        });
      }
      specs.set(id, spec);
      items.push({
        id,
        nodeId: spec.nodeId,
        ...(spec.name === undefined ? {} : { name: spec.name }),
        ...(spec.pageId === undefined ? {} : { pageId: spec.pageId }),
        ...(spec.pageName === undefined ? {} : { pageName: spec.pageName }),
        status: "queued",
        artifacts: [],
      });
    });

    const now = nowIso();
    const session: ExportSession = {
      id: `exp_${randomBytes(8).toString("hex")}`,
      documentId: pluginSession.documentId,
      sessionId: pluginSession.id,
      status: "queued",
      createdAt: now,
      updatedAt: now,
      items,
      progress: progressOf(items),
      ...(request.options === undefined ? {} : { options: request.options }),
    };

    const active: ActiveExport = {
      session,
      pluginSession,
      specs,
      reuse: request.reuseFingerprints ?? {},
      cancelled: false,
      timeoutMs: Math.max(
        1_000,
        Math.min(request.options?.timeoutMs ?? this.deps.exportItemTimeoutMs, 120_000),
      ),
      continueOnError: request.options?.continueOnError ?? true,
      promise: null,
    };

    this.sessions.set(session.id, session);
    this.active.set(session.id, active);
    await this.persist(active);

    active.promise = this.process(active).catch((error: unknown) => {
      this.deps.log.error(
        { exportId: session.id, error: error instanceof Error ? error.message : "unknown" },
        "Export session crashed",
      );
      for (const item of session.items) {
        if (item.status === "running" || item.status === "queued") {
          item.status = "failed";
          item.error = toBridgeErrorPayload(error);
          item.finishedAt = nowIso();
        }
      }
      session.status = "failed";
      session.finishedAt = nowIso();
      session.updatedAt = nowIso();
      session.progress = progressOf(session.items);
      void this.persist(active);
    });
    return session;
  }

  async get(exportId: string): Promise<ExportSession> {
    const known = this.sessions.get(exportId);
    if (known !== undefined) return known;
    const stored = await this.deps.cache.findExportSession(exportId);
    if (stored === null) {
      throw new BridgeError("NOT_FOUND", "Unknown export session.", { details: { exportId } });
    }
    this.sessions.set(stored.id, stored);
    return stored;
  }

  async cancel(exportId: string): Promise<ExportSession> {
    const active = this.active.get(exportId);
    if (active === undefined) {
      const session = await this.get(exportId);
      if (!TERMINAL_STATUSES.has(session.status)) {
        throw new BridgeError("NOT_FOUND", "Unknown export session.", { details: { exportId } });
      }
      return session;
    }

    active.cancelled = true;
    if (active.runningJobId !== undefined) {
      this.deps.runner.queue.cancel(active.runningJobId, "export cancelled");
      active.runningJobId = undefined;
    }
    const session = active.session;
    for (const item of session.items) {
      if (item.status === "queued") {
        item.status = "cancelled";
        item.finishedAt = nowIso();
      }
    }
    if (!TERMINAL_STATUSES.has(session.status)) {
      session.status = "cancelled";
      session.finishedAt = nowIso();
    }
    session.updatedAt = nowIso();
    session.progress = progressOf(session.items);
    await this.persist(active);
    return session;
  }

  async artifact(exportId: string, artifactId: string): Promise<ExportArtifactDownload> {
    const session = await this.get(exportId);
    let info: ExportArtifactInfo | undefined;
    for (const item of session.items) {
      info = item.artifacts.find((candidate) => candidate.id === artifactId);
      if (info !== undefined) break;
    }
    if (info === undefined) {
      throw new BridgeError("NOT_FOUND", "That artifact does not belong to the export.", {
        details: { exportId, artifactId },
      });
    }
    const artifact = await this.deps.cache.readArtifact(session.documentId, info.sha256);
    return { artifact, info };
  }

  async close(): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const active of this.active.values()) {
      active.cancelled = true;
      if (active.runningJobId !== undefined) {
        this.deps.runner.queue.cancel(active.runningJobId, "server shutdown");
        active.runningJobId = undefined;
      }
      for (const item of active.session.items) {
        if (item.status === "queued" || item.status === "running") {
          item.status = "cancelled";
          item.finishedAt = nowIso();
        }
      }
      if (!TERMINAL_STATUSES.has(active.session.status)) {
        active.session.status = "cancelled";
        active.session.finishedAt = nowIso();
      }
      active.session.updatedAt = nowIso();
      active.session.progress = progressOf(active.session.items);
      if (active.promise !== null) pending.push(active.promise);
      await this.persist(active).catch(() => undefined);
    }
    await Promise.allSettled(pending);
    this.active.clear();
  }

  private async process(active: ActiveExport): Promise<void> {
    const { session } = active;
    session.status = "running";
    session.updatedAt = nowIso();
    await this.persist(active);

    for (const [itemIndex, item] of session.items.entries()) {
      if (active.cancelled) {
        if (item.status === "queued") {
          item.status = "cancelled";
          item.finishedAt = nowIso();
        }
        continue;
      }

      const spec = active.specs.get(item.id);
      if (spec === undefined) {
        item.status = "failed";
        item.error = { code: "INTERNAL", message: "Export item spec disappeared." };
        continue;
      }

      item.status = "running";
      item.startedAt = nowIso();
      session.progress = progressOf(session.items);
      session.updatedAt = nowIso();
      await this.persist(active);

      try {
        await this.processItem(active, item, spec);
        this.scopeArtifactIds(item, itemIndex);
        item.status = active.cancelled ? "cancelled" : "completed";
      } catch (error) {
        if (active.cancelled) {
          item.status = "cancelled";
        } else {
          item.status = "failed";
          item.error = exportError(error);
          this.deps.log.warn(
            { exportId: session.id, itemId: item.id, nodeId: item.nodeId, code: item.error.code },
            "Export item failed",
          );
        }
        this.scopeArtifactIds(item, itemIndex);
        item.finishedAt = nowIso();
        session.progress = progressOf(session.items);
        session.updatedAt = nowIso();
        await this.persist(active);
        if (!active.continueOnError && !active.cancelled) {
          await this.finalize(active, "failed");
          return;
        }
        continue;
      }

      item.finishedAt = nowIso();
      session.progress = progressOf(session.items);
      session.updatedAt = nowIso();
      await this.persist(active);
    }

    await this.finalize(active);
  }

  /**
   * Artifact ids are opaque but must be unique within an export session. Prefixing
   * with the item's position keeps the download route unambiguous for batches.
   */
  private scopeArtifactIds(item: ExportItemResult, itemIndex: number): void {
    const prefix = `a${itemIndex + 1}-`;
    item.artifacts = item.artifacts.map((artifact) => ({
      ...artifact,
      id: `${prefix}${artifact.id}`
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, "-")
        .slice(0, 128),
    }));
  }

  private async processItem(
    active: ActiveExport,
    item: ExportItemResult,
    spec: ExportItemSpecInput,
  ): Promise<void> {
    const { session } = active;
    const documentId = session.documentId;
    const options: ExportOptions = spec.options ?? {};
    const baseName = sanitizeFilename(item.name ?? spec.name ?? item.nodeId, {
      fallback: "item",
      maxLength: 80,
    });
    const wantsJson = spec.formats.includes("json") || options.includeJson === true;
    const reuseFingerprint = active.reuse[item.id];
    const designKey = designSettingsKey(options);

    let fingerprint: string | undefined;
    let designArtifact: QueuedArtifact | undefined;
    let supplementArtifact: QueuedArtifact | undefined;

    if (wantsJson || reuseFingerprint !== undefined) {
      const execution = await this.run(active, designParams(item.nodeId, options));
      designArtifact = execution.artifacts.find((artifact) => artifact.id === "design");
      supplementArtifact = execution.artifacts.find((artifact) => artifact.id === "supplement");
      const summary = extractSummary(execution.payload);
      if (summary !== undefined) item.summary = summary;
      if (designArtifact === undefined) {
        throw new BridgeError("EXPORT_FAILED", "The plugin did not upload a design artifact.", {
          details: { nodeId: item.nodeId },
        });
      }
      fingerprint = designArtifact.sha256;
      item.fingerprint = fingerprint;
    }

    const reuseMatched = reuseFingerprint !== undefined && reuseFingerprint === fingerprint;

    // Look reuse up before recording this run's entries, so "reused" means the
    // bytes were already cached by an earlier export.
    const designHit =
      reuseMatched && wantsJson
        ? await this.deps.cache.findArtifact(documentId, {
            nodeId: item.nodeId,
            format: DESIGN_FORMAT,
            settingsKey: designKey,
            ...(fingerprint === undefined ? {} : { fingerprint }),
          })
        : null;
    const supplementHit =
      reuseMatched && wantsJson && supplementArtifact !== undefined
        ? await this.deps.cache.findArtifact(documentId, {
            nodeId: item.nodeId,
            format: SUPPLEMENT_FORMAT,
            settingsKey: designKey,
            ...(fingerprint === undefined ? {} : { fingerprint }),
          })
        : null;

    if (designArtifact !== undefined) {
      await this.deps.cache.recordEntries(documentId, [
        cacheEntry(item, "design", DESIGN_FORMAT, designKey, designArtifact, fingerprint),
        ...(supplementArtifact === undefined
          ? []
          : [
              cacheEntry(
                item,
                "supplement",
                SUPPLEMENT_FORMAT,
                designKey,
                supplementArtifact,
                fingerprint,
              ),
            ]),
      ]);
    }

    if (wantsJson && designArtifact !== undefined) {
      if (designHit !== null) item.reused = [...(item.reused ?? []), "design"];
      item.artifacts.push({
        id: "design",
        name: "design.json",
        kind: "design",
        mime: "application/json",
        size: designArtifact.size,
        sha256: designArtifact.sha256,
        format: DESIGN_FORMAT,
      });
      if (supplementArtifact !== undefined) {
        if (supplementHit !== null) item.reused = [...(item.reused ?? []), "supplement"];
        item.artifacts.push({
          id: "supplement",
          name: "supplement.json",
          kind: "supplement",
          mime: "application/json",
          size: supplementArtifact.size,
          sha256: supplementArtifact.sha256,
          format: SUPPLEMENT_FORMAT,
        });
      }
    }

    for (const format of spec.formats) {
      if (format === "json") continue;
      if (active.cancelled) return;

      if (format === "assets") {
        await this.collectAssets(active, item, options, fingerprint, reuseMatched);
        continue;
      }

      const meta = RASTER_META[format];
      const formatKey = formatSettingsKey(format, options);
      if (reuseMatched && fingerprint !== undefined) {
        const hit = await this.deps.cache.findArtifact(documentId, {
          nodeId: item.nodeId,
          format,
          settingsKey: formatKey,
          fingerprint,
        });
        if (hit !== null) {
          item.artifacts.push(hitInfo(hit, format, `${baseName}.${meta.ext}`));
          item.reused = [...(item.reused ?? []), format];
          continue;
        }
      }

      const execution = await this.run(active, exportParams(item.nodeId, format, options));
      const artifact =
        execution.artifacts.find((candidate) => candidate.id === "export") ??
        execution.artifacts[0];
      if (artifact === undefined) {
        throw new BridgeError("EXPORT_FAILED", "The plugin did not upload an export artifact.", {
          details: { nodeId: item.nodeId, format },
        });
      }
      item.artifacts.push({
        id: format,
        name: `${baseName}.${meta.ext}`,
        kind: meta.kind,
        mime: meta.mime,
        size: artifact.size,
        sha256: artifact.sha256,
        format,
      });
      await this.deps.cache.recordEntries(documentId, [
        cacheEntry(item, format, format, formatKey, artifact, fingerprint),
      ]);
    }
  }

  private async collectAssets(
    active: ActiveExport,
    item: ExportItemResult,
    options: ExportOptions,
    fingerprint: string | undefined,
    reuseMatched: boolean,
  ): Promise<void> {
    const documentId = active.session.documentId;
    const strategy = options.assetStrategy ?? "images";
    const assetKey = settingsKey({ strategy });

    if (reuseMatched && fingerprint !== undefined) {
      const hits = await this.deps.cache.findAll(documentId, {
        nodeId: item.nodeId,
        format: ASSET_FORMAT,
        settingsKey: assetKey,
        fingerprint,
      });
      if (hits.length > 0) {
        for (const hit of hits) {
          item.artifacts.push(
            hitInfo(hit, ASSET_FORMAT, hit.artifact.name ?? `${hit.entry.id}.bin`),
          );
        }
        item.reused = [...(item.reused ?? []), "assets"];
        return;
      }
    }

    const execution = await this.run(active, {
      type: "node.assets",
      nodeId: item.nodeId,
      strategy,
    });
    let index = 0;
    for (const artifact of execution.artifacts) {
      index += 1;
      const artifactId = `asset-${index}`;
      const name = sanitizeFilename(artifact.name, { fallback: `asset-${index}`, maxLength: 120 });
      item.artifacts.push({
        id: artifactId,
        name,
        kind: artifact.kind === "other" ? "asset" : artifact.kind,
        mime: artifact.mime,
        size: artifact.size,
        sha256: artifact.sha256,
        format: ASSET_FORMAT,
      });
      await this.deps.cache.recordEntries(documentId, [
        cacheEntry(item, artifactId, ASSET_FORMAT, assetKey, artifact, fingerprint),
      ]);
    }
  }

  private async run(active: ActiveExport, params: JobParams): Promise<JobExecution> {
    const execution = await runJob(this.deps.runner, {
      session: active.pluginSession,
      params,
      timeoutMs: active.timeoutMs,
      onQueued: (job) => {
        active.runningJobId = job.id;
      },
    });
    active.runningJobId = undefined;
    return execution;
  }

  private async finalize(active: ActiveExport, forced?: "failed"): Promise<void> {
    const { session } = active;
    if (active.cancelled || session.status === "cancelled") {
      session.status = "cancelled";
      for (const item of session.items) {
        if (item.status === "queued" || item.status === "running") {
          item.status = "cancelled";
          item.finishedAt ??= nowIso();
        }
      }
    } else if (forced === "failed") {
      session.status = "failed";
      for (const item of session.items) {
        if (item.status === "queued") {
          item.status = "skipped";
          item.finishedAt = nowIso();
        }
      }
    } else {
      const progress = progressOf(session.items);
      session.progress = progress;
      if (
        progress.failed === 0 &&
        progress.cancelled === 0 &&
        progress.queued === 0 &&
        progress.running === 0
      ) {
        session.status = "completed";
      } else if (progress.completed > 0 || progress.skipped > 0) {
        session.status = "partial";
      } else {
        session.status = "failed";
      }
    }
    session.progress = progressOf(session.items);
    session.finishedAt = nowIso();
    session.updatedAt = nowIso();
    this.active.delete(session.id);
    await this.persist(active);
  }

  private async persist(active: ActiveExport): Promise<void> {
    try {
      await this.deps.cache.writeExportSession(active.session);
    } catch (error) {
      this.deps.log.warn(
        { exportId: active.session.id, error: error instanceof Error ? error.message : "unknown" },
        "Could not persist the export session.",
      );
    }
  }

  private markRestarted(session: ExportSession): ExportSession {
    const now = nowIso();
    const restarted: ExportSession = {
      ...session,
      items: session.items.map((item) => {
        if (item.status !== "queued" && item.status !== "running") return item;
        return {
          ...item,
          status: "failed" as const,
          finishedAt: now,
          error: {
            code: "INTERNAL" as const,
            message: "The bridge restarted while this export was running. Run the export again.",
            retryable: true,
          },
        };
      }),
      updatedAt: now,
      finishedAt: now,
    };
    const completed = restarted.items.filter((item) => item.status === "completed").length;
    restarted.status = completed > 0 ? "partial" : "failed";
    restarted.progress = progressOf(restarted.items);
    return restarted;
  }
}

function extractSummary(payload: unknown): NodeSummary | undefined {
  if (payload === null || typeof payload !== "object") return undefined;
  const summary = (payload as { summary?: unknown }).summary;
  if (summary === null || typeof summary !== "object") return undefined;
  const candidate = summary as { id?: unknown; name?: unknown; type?: unknown };
  if (typeof candidate.id !== "string" || typeof candidate.name !== "string") return undefined;
  if (typeof candidate.type !== "string") return undefined;
  return summary as NodeSummary;
}

function progressOf(items: readonly ExportItemResult[]): ExportProgress {
  const progress: ExportProgress = {
    total: items.length,
    queued: 0,
    running: 0,
    completed: 0,
    skipped: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const item of items) {
    if (item.status === "queued") progress.queued += 1;
    else if (item.status === "running") progress.running += 1;
    else if (item.status === "completed") progress.completed += 1;
    else if (item.status === "skipped") progress.skipped += 1;
    else if (item.status === "failed") progress.failed += 1;
    else progress.cancelled += 1;
  }
  return progress;
}

function cacheEntry(
  item: ExportItemResult,
  id: string,
  format: string,
  key: string,
  artifact: QueuedArtifact,
  fingerprint: string | undefined,
) {
  return {
    id,
    nodeId: item.nodeId,
    ...(item.name === undefined ? {} : { nodeName: item.name }),
    ...(item.pageId === undefined ? {} : { pageId: item.pageId }),
    format,
    settingsKey: key,
    ...(fingerprint === undefined ? {} : { fingerprint }),
    artifactSha256: artifact.sha256,
    createdAt: nowIso(),
  };
}

function hitInfo(hit: CacheHit, format: string, fallbackName: string): ExportArtifactInfo {
  return {
    id: hit.entry.id,
    name: hit.artifact.name ?? fallbackName,
    kind: hit.artifact.kind,
    mime: hit.artifact.mime,
    size: hit.artifact.size,
    sha256: hit.artifact.sha256,
    format,
  };
}

function exportError(error: unknown): BridgeErrorPayload {
  return toBridgeErrorPayload(error);
}
