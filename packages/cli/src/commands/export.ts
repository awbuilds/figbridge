import path from "node:path";
import {
  BridgeError,
  DEFAULT_PNG_SCALE,
  EXPORT_FORMATS,
  type ExportFormat,
} from "@figbridge/shared";
import { safeJoin, sanitizeFilename } from "@figbridge/shared/node";
import type { Command } from "commander";
import { formatBytesHuman } from "../output/human.js";
import { assertNodeId } from "../util/ids.js";
import {
  ensureDirectory,
  isDirectory,
  pathExists,
  prepareOutputDirectory,
  resolveUserPath,
} from "../util/paths.js";
import { contextFor, type CommandDeps } from "./shared.js";
import { downloadItemArtifacts } from "./export-files.js";
import { findArtifact, runSingleExport } from "./export-runner.js";
import {
  collectOfflineAssets,
  copyCachedArtifact,
  loadOfflineCacheFor,
  requireOfflineArtifact,
  requireOfflineFingerprint,
} from "./offline-export.js";

interface ExportCommandOptions {
  format: string;
  output?: string;
  scale?: number;
}

const CONVENTIONAL_NAMES: Record<string, string> = {
  json: "design.json",
  png: "preview.png",
  svg: "screen.svg",
  jpg: "screen.jpg",
  pdf: "screen.pdf",
};

interface WrittenFile {
  path: string;
  kind: string;
  mime: string;
  size: number;
  sha256: string;
}

function isExportFormat(value: string): value is ExportFormat {
  return (EXPORT_FORMATS as readonly string[]).includes(value);
}

function formatSettings(format: ExportFormat, scale: number): Record<string, unknown> {
  if (format === "png" || format === "jpg") return { scale };
  return {};
}

export async function resolveExportTarget(
  ctxDir: string,
  output: string | undefined,
  format: ExportFormat,
  nodeId: string,
): Promise<{ target: string; fileTarget: boolean }> {
  if (output === undefined) {
    return {
      target: path.join(
        ctxDir,
        `figbridge-export-${sanitizeFilename(nodeId.replace(/[:;]/g, "-"), { fallback: "node" })}`,
      ),
      fileTarget: false,
    };
  }
  const target = resolveUserPath(output, ctxDir);
  if (format === "assets") return { target, fileTarget: false };
  if (await pathExists(target)) {
    return { target, fileTarget: !(await isDirectory(target)) };
  }
  if (output.endsWith("/") || output.endsWith(path.sep)) {
    return { target, fileTarget: false };
  }
  return { target, fileTarget: true };
}

export function registerExport(program: Command, deps: CommandDeps): void {
  program
    .command("export <id>")
    .description("Export one node in a single format (json, png, svg, jpg, pdf or assets).")
    .requiredOption("--format <format>", "json, png, svg, jpg, pdf or assets.")
    .option("--output <path>", "File path (single format) or output directory.")
    .option("--scale <scale>", "PNG/JPG scale (0.1-4, default 2).", (value) => Number(value))
    .action(async (id: string, options: ExportCommandOptions, command: Command) => {
      const ctx = contextFor(command, deps);
      const nodeId = assertNodeId(id);
      if (!isExportFormat(options.format)) {
        throw new BridgeError(
          "VALIDATION_FAILED",
          `--format must be one of ${EXPORT_FORMATS.join(", ")}.`,
        );
      }
      const format = options.format;
      const scale = options.scale ?? DEFAULT_PNG_SCALE;
      if (format === "png" || format === "jpg") {
        if (!Number.isFinite(scale) || scale < 0.1 || scale > 4) {
          throw new BridgeError("VALIDATION_FAILED", "--scale must be between 0.1 and 4.");
        }
      }

      const { target, fileTarget } = await resolveExportTarget(
        ctx.io.cwd,
        options.output,
        format,
        nodeId,
      );
      if (!ctx.options.offline && fileTarget) {
        if (!ctx.options.force && (await pathExists(target))) {
          throw new BridgeError(
            "VALIDATION_FAILED",
            `${target} already exists. Pass --force to overwrite it.`,
          );
        }
        await ensureDirectory(path.dirname(target));
      }
      const written: WrittenFile[] = [];
      let fingerprint: string | undefined;

      if (ctx.options.offline) {
        if (format === "assets" && fileTarget) {
          throw new BridgeError("VALIDATION_FAILED", "Asset exports always write a directory.");
        }
        const cache = await loadOfflineCacheFor(ctx);
        fingerprint = requireOfflineFingerprint(cache, nodeId);
        if (fileTarget) {
          if (!ctx.options.force && (await pathExists(target))) {
            throw new BridgeError(
              "VALIDATION_FAILED",
              `${target} already exists. Pass --force to overwrite it.`,
            );
          }
          await ensureDirectory(path.dirname(target));
          const match = await requireOfflineArtifact(ctx, cache, {
            nodeId,
            format,
            formats: format === "jpg" ? ["jpg", "jpeg"] : [format],
            ...(format === "png" || format === "jpg"
              ? { settings: formatSettings(format, scale) }
              : {}),
          });
          const copied = await copyCachedArtifact(match, target);
          written.push({
            path: target,
            kind: match.artifact.kind,
            mime: match.artifact.mime,
            size: copied.size,
            sha256: copied.sha256,
          });
          ctx.meta.documentId = match.documentId;
        } else {
          await prepareOutputDirectory(target, ctx.options.force);
          {
            const design = await requireOfflineArtifact(ctx, cache, {
              nodeId,
              format: "json",
              formats: ["json"],
            });
            const designTarget = safeJoin(target, "design.json");
            const copied = await copyCachedArtifact(design, designTarget);
            written.push({
              path: "design.json",
              kind: "design",
              mime: design.artifact.mime,
              size: copied.size,
              sha256: copied.sha256,
            });
            ctx.meta.documentId = design.documentId;
            const supplement = await requireOfflineArtifact(ctx, cache, {
              nodeId,
              format: "supplement",
              formats: ["supplement"],
            }).catch(() => undefined);
            if (supplement !== undefined) {
              const supplementTarget = safeJoin(target, "supplement.json");
              const supplementCopy = await copyCachedArtifact(supplement, supplementTarget);
              written.push({
                path: "supplement.json",
                kind: "supplement",
                mime: supplement.artifact.mime,
                size: supplementCopy.size,
                sha256: supplementCopy.sha256,
              });
            }
          }
          if (format === "assets") {
            const assets = await collectOfflineAssets(cache, nodeId);
            if (assets.length === 0) {
              throw new BridgeError("CACHE_MISS", `No cached assets exist for node ${nodeId}.`, {
                details: {
                  suggestions: [`Run: figbridge export ${nodeId} --format assets (online)`],
                },
              });
            }
            await ensureDirectory(path.join(target, "assets"));
            const used = new Set<string>();
            for (const asset of assets) {
              let name = sanitizeFilename(asset.artifact.name ?? asset.artifact.sha256, {
                fallback: asset.artifact.sha256,
              });
              if (used.has(name)) name = `${name}-${asset.artifact.sha256.slice(0, 8)}`;
              used.add(name);
              const assetTarget = safeJoin(target, "assets", name);
              const copied = await copyCachedArtifact(asset, assetTarget);
              written.push({
                path: `assets/${name}`,
                kind: asset.artifact.kind,
                mime: asset.artifact.mime,
                size: copied.size,
                sha256: copied.sha256,
              });
            }
          } else if (format !== "json") {
            const artifact = await requireOfflineArtifact(ctx, cache, {
              nodeId,
              format,
              formats: format === "jpg" ? ["jpg", "jpeg"] : [format],
              ...(format === "png" || format === "jpg"
                ? { settings: formatSettings(format, scale) }
                : {}),
            });
            const name = CONVENTIONAL_NAMES[format] ?? `screen.${format}`;
            const copied = await copyCachedArtifact(artifact, safeJoin(target, name));
            written.push({
              path: name,
              kind: artifact.artifact.kind,
              mime: artifact.artifact.mime,
              size: copied.size,
              sha256: copied.sha256,
            });
          }
        }
        ctx.setSource("cache");
      } else {
        const api = await ctx.api();
        const formats: ExportFormat[] =
          format === "assets"
            ? ["json", "assets"]
            : format === "json"
              ? ["json"]
              : ["json", format];
        const { session, item } = await runSingleExport(ctx, {
          nodeId,
          formats,
          options: {
            includeSupplement: true,
            ...(format === "png" || format === "jpg" ? { pngScale: scale } : {}),
            ...(format === "assets" ? { assetStrategy: "images" } : {}),
          },
        });
        fingerprint = item.fingerprint;
        if (fileTarget) {
          const artifact = findArtifact(item.artifacts, format);
          if (artifact === undefined) {
            throw new BridgeError(
              "EXPORT_FAILED",
              `The server did not return a ${format} artifact for node ${nodeId}.`,
            );
          }
          const result = await api.downloadExportArtifact(
            session.id,
            artifact.id,
            target,
            artifact.sha256,
          );
          written.push({
            path: target,
            kind: artifact.kind,
            mime: artifact.mime,
            size: result.size,
            sha256: result.sha256,
          });
        } else {
          await prepareOutputDirectory(target, ctx.options.force);
          const downloaded = await downloadItemArtifacts(ctx, session.id, item.artifacts, target);
          written.push(...downloaded.written);
        }
        ctx.setSource("live");
      }

      const outputIsFile = fileTarget;
      const summary = written
        .map((file) => `${file.path} (${formatBytesHuman(file.size)})`)
        .join(", ");
      ctx.out.success(`Wrote ${summary || target}.`);
      ctx.emitSuccess({
        nodeId,
        format,
        output: target,
        directory: !outputIsFile,
        ...(fingerprint === undefined ? {} : { fingerprint }),
        files: written,
        source: ctx.options.offline ? "cache" : "live",
      });
      deps.exit(0);
      return;
    });
}
