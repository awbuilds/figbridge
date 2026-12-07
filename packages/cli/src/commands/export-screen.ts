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
import { ensureDirectory, prepareOutputDirectory, resolveUserPath } from "../util/paths.js";
import { contextFor, type CommandDeps } from "./shared.js";
import { runSingleExport } from "./export-runner.js";
import {
  collectOfflineAssets,
  copyCachedArtifact,
  loadOfflineCacheFor,
  requireOfflineArtifact,
  requireOfflineFingerprint,
} from "./offline-export.js";
import {
  finalizeScreenBundle,
  materializeScreenBundle,
  type BundleArtifactInfo,
  type FinalizeResult,
} from "../exports/screen.js";

interface ExportScreenOptions {
  output: string;
  formats?: string;
  assets?: string;
  scale?: number;
}

const CONVENTIONAL_NAMES: Record<string, string> = {
  png: "preview.png",
  svg: "screen.svg",
  jpg: "screen.jpg",
  pdf: "screen.pdf",
};

function isExportFormat(value: string): value is ExportFormat {
  return (EXPORT_FORMATS as readonly string[]).includes(value);
}

function parseFormats(input: string | undefined): ExportFormat[] {
  const raw = (input ?? "json,png,svg")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  const formats: ExportFormat[] = [];
  for (const entry of raw) {
    if (!isExportFormat(entry)) {
      throw new BridgeError(
        "VALIDATION_FAILED",
        `Unknown format "${entry}". Use: ${EXPORT_FORMATS.join(", ")}.`,
      );
    }
    if (!formats.includes(entry)) formats.push(entry);
  }
  if (!formats.includes("json")) formats.unshift("json");
  return formats;
}

function parseAssets(input: string | undefined): "images" | "icons" | "all" | undefined {
  if (input === undefined) return undefined;
  if (input === "images" || input === "icons" || input === "all") return input;
  throw new BridgeError("VALIDATION_FAILED", "--assets must be images, icons or all.");
}

function bundleIncomplete(result: FinalizeResult): boolean {
  return result.warnings.some(
    (warning) =>
      warning.startsWith("design.json is missing") ||
      warning.startsWith("spec.md could not be generated"),
  );
}

export function registerExportScreen(program: Command, deps: CommandDeps): void {
  program
    .command("export-screen <id>")
    .description(
      "Export one screen as a bundle: design.json, preview, spec.md, metadata and assets.",
    )
    .requiredOption("--output <dir>", "Screen bundle directory.")
    .option("--formats <list>", "Comma-separated formats (default json,png,svg).")
    .option("--assets <strategy>", "Extract assets: images, icons or all.")
    .option("--scale <scale>", "PNG/JPG scale (0.1-4, default 2).", (value) => Number(value))
    .action(async (id: string, options: ExportScreenOptions, command: Command) => {
      const ctx = contextFor(command, deps);
      const nodeId = assertNodeId(id);
      const formats = parseFormats(options.formats);
      const assetStrategy = parseAssets(options.assets);
      if (assetStrategy !== undefined && !formats.includes("assets")) formats.push("assets");
      const scale = options.scale ?? DEFAULT_PNG_SCALE;
      if (
        (formats.includes("png") || formats.includes("jpg")) &&
        (!Number.isFinite(scale) || scale < 0.1 || scale > 4)
      ) {
        throw new BridgeError("VALIDATION_FAILED", "--scale must be between 0.1 and 4.");
      }
      const output = resolveUserPath(options.output, ctx.io.cwd);
      await prepareOutputDirectory(output, ctx.options.force);

      let result: FinalizeResult;
      let source: "live" | "cache";

      if (ctx.options.offline) {
        const cache = await loadOfflineCacheFor(ctx);
        const fingerprint = requireOfflineFingerprint(cache, nodeId);
        const artifacts: BundleArtifactInfo[] = [];
        const design = await requireOfflineArtifact(ctx, cache, {
          nodeId,
          format: "json",
          formats: ["json"],
        });
        const designCopy = await copyCachedArtifact(design, safeJoin(output, "design.json"));
        artifacts.push({
          artifactId: design.entry.id,
          name: "design.json",
          kind: "design",
          mime: design.artifact.mime,
          size: designCopy.size,
          sha256: designCopy.sha256,
          relPath: "design.json",
        });
        ctx.meta.documentId = design.documentId;

        const supplement = await requireOfflineArtifact(ctx, cache, {
          nodeId,
          format: "supplement",
          formats: ["supplement"],
        }).catch(() => undefined);
        if (supplement !== undefined) {
          const copied = await copyCachedArtifact(supplement, safeJoin(output, "supplement.json"));
          artifacts.push({
            artifactId: supplement.entry.id,
            name: "supplement.json",
            kind: "supplement",
            mime: supplement.artifact.mime,
            size: copied.size,
            sha256: copied.sha256,
            relPath: "supplement.json",
          });
        }

        for (const format of formats) {
          if (format === "json" || format === "assets") continue;
          const match = await requireOfflineArtifact(ctx, cache, {
            nodeId,
            format,
            formats: format === "jpg" ? ["jpg", "jpeg"] : [format],
            ...(format === "png" || format === "jpg" ? { settings: { scale } } : {}),
          });
          const name = CONVENTIONAL_NAMES[format] ?? `screen.${format}`;
          const copied = await copyCachedArtifact(match, safeJoin(output, name));
          artifacts.push({
            artifactId: match.entry.id,
            name,
            kind: match.artifact.kind,
            mime: match.artifact.mime,
            size: copied.size,
            sha256: copied.sha256,
            relPath: name,
          });
        }

        if (formats.includes("assets")) {
          const assets = await collectOfflineAssets(cache, nodeId);
          if (assets.length === 0) {
            ctx.out.warn("No cached assets exist for this node; assets/index.json will be empty.");
          }
          await ensureDirectory(path.join(output, "assets"));
          const used = new Set<string>();
          for (const asset of assets) {
            let name = sanitizeFilename(asset.artifact.name ?? asset.artifact.sha256, {
              fallback: asset.artifact.sha256,
            });
            if (used.has(name)) name = `${name}-${asset.artifact.sha256.slice(0, 8)}`;
            used.add(name);
            const relPath = `assets/${name}`;
            const copied = await copyCachedArtifact(asset, safeJoin(output, "assets", name));
            artifacts.push({
              artifactId: asset.entry.id,
              name,
              kind: asset.artifact.kind,
              mime: asset.artifact.mime,
              size: copied.size,
              sha256: copied.sha256,
              relPath,
            });
          }
        }

        result = await finalizeScreenBundle({
          bundleDir: output,
          nodeId,
          pageId: design.entry.pageId ?? "",
          pageName: "",
          fingerprint,
          source: "cache",
          formats,
          artifacts,
        });
        source = "cache";
        ctx.setSource("cache");
      } else {
        const { session, item } = await runSingleExport(ctx, {
          nodeId,
          formats,
          options: {
            includeSupplement: true,
            ...(formats.includes("png") || formats.includes("jpg") ? { pngScale: scale } : {}),
            ...(assetStrategy === undefined ? {} : { assetStrategy }),
          },
        });
        result = await materializeScreenBundle({
          ctx,
          exportId: session.id,
          item,
          bundleDir: output,
          source: "live",
          formats,
        });
        source = "live";
        ctx.setSource("live");
      }

      for (const warning of result.warnings) ctx.out.warn(warning);
      ctx.out.success(
        `Wrote screen bundle to ${output} (${result.files.length} files, ${formatBytesHuman(
          result.files.reduce((total, file) => total + file.size, 0),
        )}).`,
      );
      if (result.specPath !== undefined) {
        ctx.out.info(`Spec: ${result.specPath}`);
      }
      ctx.emitSuccess({
        nodeId,
        output,
        fingerprint: result.fingerprint,
        formats,
        files: result.files,
        components: result.components,
        warnings: result.warnings,
        source,
      });
      deps.exit(bundleIncomplete(result) ? 1 : 0);
      return;
    });
}
