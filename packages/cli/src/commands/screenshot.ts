import fs from "node:fs/promises";
import path from "node:path";
import { BridgeError, DEFAULT_PNG_SCALE, MAX_PNG_SCALE, MIN_PNG_SCALE } from "@figbridge/shared";
import { copyFileAtomic, sha256File } from "@figbridge/shared/node";
import type { Command } from "commander";
import { loadOfflineCache, lookupCachedArtifact } from "../offline/cache-reader.js";
import { assertNodeId } from "../util/ids.js";
import { ensureDirectory, pathExists, resolveUserPath } from "../util/paths.js";
import { contextFor, type CommandDeps } from "./shared.js";

interface ScreenshotOptions {
  output: string;
  scale?: number;
  format?: "png" | "jpg";
}

export function registerScreenshot(program: Command, deps: CommandDeps): void {
  program
    .command("screenshot <id>")
    .description("Export a single node to a PNG or JPG file.")
    .requiredOption("--output <file>", "Destination file path.")
    .option("--scale <scale>", "Export scale (0.1-4, default 2).", (value) => Number(value))
    .option("--format <format>", "png or jpg (default png).", "png")
    .action(async (id: string, options: ScreenshotOptions, command: Command) => {
      const ctx = contextFor(command, deps);
      const nodeId = assertNodeId(id);
      const format = options.format ?? "png";
      if (format !== "png" && format !== "jpg") {
        throw new BridgeError("VALIDATION_FAILED", "--format must be png or jpg.");
      }
      const scale = options.scale ?? DEFAULT_PNG_SCALE;
      if (!Number.isFinite(scale) || scale < MIN_PNG_SCALE || scale > MAX_PNG_SCALE) {
        throw new BridgeError(
          "VALIDATION_FAILED",
          `--scale must be between ${MIN_PNG_SCALE} and ${MAX_PNG_SCALE}.`,
        );
      }
      const target = resolveUserPath(options.output, ctx.io.cwd);
      if (await pathExists(target)) {
        const stat = await fs.stat(target);
        if (stat.isDirectory()) {
          throw new BridgeError("VALIDATION_FAILED", `--output "${target}" is a directory.`);
        }
        if (!ctx.options.force) {
          throw new BridgeError(
            "VALIDATION_FAILED",
            `${target} already exists. Pass --force to overwrite it.`,
            { details: { output: target } },
          );
        }
      }
      await ensureDirectory(path.dirname(target));

      let size: number;
      let sha256: string;
      let source: "live" | "cache";

      if (ctx.options.offline) {
        const cache = await loadOfflineCache(ctx.home);
        for (const warning of cache.warnings) ctx.out.warn(warning);
        const match = await lookupCachedArtifact(
          cache,
          {
            nodeId,
            formats: format === "jpg" ? ["jpg", "jpeg"] : ["png"],
            settings: { scale },
          },
          (message) => ctx.out.warn(message),
        );
        if (match === undefined) {
          throw new BridgeError(
            "CACHE_MISS",
            `No cached ${format.toUpperCase()} artifact exists for node ${nodeId} with these settings.`,
            {
              details: {
                nodeId,
                format,
                scale,
                suggestions: [
                  "Run: figbridge screenshot " + nodeId + " --output <file> (online)",
                  "Or export the screen online first, then retry with --offline",
                ],
              },
            },
          );
        }
        await copyFileAtomic(match.artifactPath, target, 0o644);
        const digest = await sha256File(target);
        if (digest !== match.artifact.sha256) {
          await fs.rm(target, { force: true }).catch(() => undefined);
          throw new BridgeError("CACHE_CORRUPT", "The copied cache artifact failed its checksum.", {
            details: { expected: match.artifact.sha256, actual: digest },
          });
        }
        size = match.artifact.size;
        sha256 = digest;
        source = "cache";
        ctx.setSource("cache");
        ctx.meta.documentId = match.documentId;
      } else {
        const api = await ctx.api();
        const result = await api.downloadNodeBinary(nodeId, format, target, { scale });
        size = result.size;
        sha256 = result.sha256;
        source = "live";
        ctx.setSource("live");
      }

      ctx.out.success(
        `Wrote ${format.toUpperCase()} ${ctx.formatBytes(size)} to ${target} ${ctx.out.colors.dim(
          `sha256 ${sha256.slice(0, 16)}…`,
        )}`,
      );
      ctx.emitSuccess({
        nodeId,
        path: target,
        format,
        scale,
        size,
        sha256,
        source,
      });
      deps.exit(0);
      return;
    });
}
