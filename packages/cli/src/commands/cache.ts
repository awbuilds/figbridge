import fs from "node:fs/promises";
import path from "node:path";
import { BridgeError, type CacheStatus } from "@figbridge/shared";
import { directorySize } from "@figbridge/shared/node";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { formatBytesHuman, formatIsoShort } from "../output/human.js";
import { renderTable } from "../output/table.js";
import { loadOfflineCache, type OfflineCache } from "../offline/cache-reader.js";
import { directoryFiles } from "../exports/screen.js";
import { assertDocumentId } from "../util/ids.js";
import { daysAgoIso } from "../util/time.js";
import { confirmAction } from "../util/confirm.js";
import { contextFor, type CommandDeps } from "./shared.js";

interface ClearOptions {
  all?: boolean;
  document?: string;
  olderThan?: number;
  yes?: boolean;
}

async function localStatus(ctx: CliContext): Promise<{ status: CacheStatus; cache: OfflineCache }> {
  const cache = await loadOfflineCache(ctx.home);
  for (const warning of cache.warnings) ctx.out.warn(warning);
  const documents = [];
  let totalBytes = 0;
  let artifactCount = 0;
  let entryCount = 0;
  for (const document of cache.documents) {
    const bytes = await directorySize(document.paths.root);
    totalBytes += bytes;
    artifactCount += Object.keys(document.index.artifacts).length;
    entryCount += document.index.entries.length;
    documents.push({
      documentId: document.documentId,
      documentName: document.documentName,
      bytes,
      artifactCount: Object.keys(document.index.artifacts).length,
      entryCount: document.index.entries.length,
      updatedAt: document.index.updatedAt,
    });
  }
  return {
    status: {
      home: path.join(ctx.home, "cache"),
      totalBytes,
      documentCount: documents.length,
      artifactCount,
      entryCount,
      documents,
    },
    cache,
  };
}

async function clearLocal(
  ctx: CliContext,
  cache: OfflineCache,
  options: ClearOptions,
): Promise<{ documents: number; bytes: number; files: number }> {
  const cutoff = options.olderThan === undefined ? undefined : daysAgoIso(options.olderThan);
  const selected = cache.documents.filter((document) => {
    if (options.document !== undefined && document.documentId !== options.document) return false;
    if (cutoff !== undefined && document.index.updatedAt >= cutoff) return false;
    return true;
  });
  let bytes = 0;
  let files = 0;
  for (const document of selected) {
    bytes += await directorySize(document.paths.root);
    files += (await directoryFiles(document.paths.root)).length;
    await fs.rm(document.paths.root, { recursive: true, force: true });
  }
  return { documents: selected.length, bytes, files };
}

function printStatus(ctx: CliContext, status: CacheStatus, source: "live" | "cache"): void {
  ctx.out.detail(
    `Cache: ${formatBytesHuman(status.totalBytes)} in ${status.documentCount} document(s), ${status.artifactCount} artifact(s), ${status.entryCount} entry/entries.`,
  );
  ctx.out.detail(`Home: ${status.home}`);
  if (status.documents.length > 0) {
    ctx.out.detail("");
    ctx.out.detail(
      renderTable(
        status.documents,
        [
          { header: "Document", value: (document) => document.documentName, maxWidth: 30 },
          { header: "ID", value: (document) => document.documentId },
          { header: "Size", value: (document) => formatBytesHuman(document.bytes), align: "right" },
          {
            header: "Artifacts",
            value: (document) => String(document.artifactCount),
            align: "right",
          },
          { header: "Entries", value: (document) => String(document.entryCount), align: "right" },
          { header: "Updated", value: (document) => formatIsoShort(document.updatedAt) },
        ],
        ctx.out.colors,
      ),
    );
  }
  if (source === "cache") ctx.out.info("Source: local cache (server unavailable or --offline).");
}

export function registerCache(program: Command, deps: CommandDeps): void {
  const cache = program.command("cache").description("Inspect or clear the local design cache.");

  cache
    .command("status")
    .description("Show cache size and documents.")
    .action(async (_options: unknown, command: Command) => {
      const ctx = contextFor(command, deps);
      if (ctx.options.offline) {
        const { status } = await localStatus(ctx);
        ctx.setSource("cache");
        printStatus(ctx, status, "cache");
        ctx.emitSuccess({ ...status, source: "cache" });
        deps.exit(0);
        return;
      }
      try {
        const api = await ctx.api();
        const status = await api.getCacheStatus();
        ctx.setSource("live");
        printStatus(ctx, status, "live");
        ctx.emitSuccess({ ...status, source: "live" });
      } catch (error) {
        if (!(error instanceof BridgeError) || error.code !== "SERVER_UNAVAILABLE") throw error;
        ctx.out.warn("The bridge is unavailable; showing the local cache instead.");
        const { status } = await localStatus(ctx);
        ctx.setSource("cache");
        printStatus(ctx, status, "cache");
        ctx.emitSuccess({ ...status, source: "cache" });
      }
      deps.exit(0);
      return;
    });

  cache
    .command("clear")
    .description("Clear all cached documents, one document, or entries older than N days.")
    .option("--all", "Clear every cached document.", false)
    .option("--document <id>", "Clear one local document id.")
    .option("--older-than <days>", "Clear entries older than N days.", (value) => Number(value))
    .option("--yes", "Skip the confirmation prompt.", false)
    .action(async (options: ClearOptions, command: Command) => {
      const ctx = contextFor(command, deps);
      const selectors = [
        options.all === true,
        options.document !== undefined,
        options.olderThan !== undefined,
      ].filter(Boolean).length;
      if (selectors === 0) {
        throw new BridgeError(
          "VALIDATION_FAILED",
          "Choose what to clear: --all, --document <id>, or --older-than <days>.",
        );
      }
      if (options.all === true && options.document !== undefined) {
        throw new BridgeError("VALIDATION_FAILED", "--all and --document are mutually exclusive.");
      }
      if (options.olderThan !== undefined) {
        if (!Number.isInteger(options.olderThan) || options.olderThan < 0) {
          throw new BridgeError(
            "VALIDATION_FAILED",
            "--older-than must be a non-negative integer.",
          );
        }
      }
      const documentId =
        options.document === undefined ? undefined : assertDocumentId(options.document);
      const scope =
        options.all === true
          ? "every cached document"
          : documentId !== undefined
            ? `cache for ${documentId}`
            : `cache older than ${options.olderThan ?? 0} day(s)`;
      const confirmed = await confirmAction(ctx, `Clear ${scope}? This cannot be undone.`, {
        yes: options.yes === true,
        destructive: true,
      });
      if (!confirmed) {
        throw new BridgeError("BAD_REQUEST", "Cache clear cancelled.");
      }

      if (ctx.options.offline) {
        const { cache: offline } = await localStatus(ctx);
        const cleared = await clearLocal(ctx, offline, options);
        ctx.setSource("cache");
        ctx.out.success(
          `Cleared ${cleared.documents} document(s), ${cleared.files} file(s), ${formatBytesHuman(cleared.bytes)}.`,
        );
        ctx.emitSuccess({ cleared, scope, source: "cache" });
        deps.exit(0);
        return;
      }

      try {
        const api = await ctx.api();
        const raw = await api.clearCache({
          ...(options.all === true ? { all: true } : {}),
          ...(documentId === undefined ? {} : { documentId }),
          ...(options.olderThan === undefined ? {} : { olderThanDays: options.olderThan }),
        });
        ctx.setSource("live");
        ctx.out.success(`Cleared ${scope}.`);
        ctx.emitSuccess({ cleared: raw, scope, source: "live" });
      } catch (error) {
        if (!(error instanceof BridgeError) || error.code !== "SERVER_UNAVAILABLE") throw error;
        ctx.out.warn("The bridge is unavailable; clearing the local cache directly.");
        const { cache: offline } = await localStatus(ctx);
        const cleared = await clearLocal(ctx, offline, options);
        ctx.setSource("cache");
        ctx.out.success(
          `Cleared ${cleared.documents} document(s), ${cleared.files} file(s), ${formatBytesHuman(cleared.bytes)}.`,
        );
        ctx.emitSuccess({ cleared, scope, source: "cache" });
      }
      deps.exit(0);
      return;
    });
}
