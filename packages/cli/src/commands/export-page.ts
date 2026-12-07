import { BridgeError, DEFAULT_PNG_SCALE } from "@figbridge/shared";
import type { Command } from "commander";
import { buildExportPlan } from "../exports/plan.js";
import { parseFormatsOption } from "../exports/formats.js";
import { runBatch } from "../exports/batch.js";
import { resolveUserPath } from "../util/paths.js";
import { contextFor, installCancellation, type CommandDeps } from "./shared.js";
import { loadPlanSource, assertOfflineBatchAllowed, shellQuote } from "./plan-source.js";
import { printPlan } from "./plan-output.js";

interface ExportPageOptions {
  output: string;
  exclude?: string[];
  scale?: number;
  formats?: string;
  dryRun?: boolean;
  resume?: boolean;
  force?: boolean;
}

export function batchData(result: Awaited<ReturnType<typeof runBatch>>): Record<string, unknown> {
  return {
    manifestPath: result.manifestPath,
    indexPath: result.indexPath,
    counts: result.manifest.counts,
    items: result.manifest.items,
    failures: result.manifest.failures,
    warnings: result.manifest.warnings,
    skipped: result.skipped,
    ...(result.sessionId === undefined ? {} : { exportId: result.sessionId }),
    cancelled: result.cancelled,
    exitCode: result.exitCode,
  };
}

export function registerExportPage(program: Command, deps: CommandDeps): void {
  program
    .command("export-page [page]")
    .description(
      "Export every top-level screen on a page, with a manifest and DESIGN_INDEX.md. Default: re-export every planned screen and overwrite its files; use --resume to skip verified screens or --force to ignore the previous manifest.",
    )
    .requiredOption("--output <dir>", "Output directory.")
    .option("--exclude <patterns...>", "Exclude screens by name, id, type or path glob.")
    .option("--scale <scale>", "PNG scale (0.1-4, default 2).", (value) => Number(value))
    .option("--formats <list>", "Comma-separated formats (default json,png,svg).")
    .option("--dry-run", "Print the plan without writing or exporting.", false)
    .option(
      "--resume",
      "Skip screens whose manifest checksums still match (not the default).",
      false,
    )
    .option(
      "--force",
      "Ignore the existing manifest and previous fingerprints (not the default).",
      false,
    )
    .addHelpText(
      "after",
      "\nDefault (neither flag): re-export every planned screen and overwrite its files.\nArtifact reuse still uses the existing manifest unless --force is given.\n",
    )
    .action(async (page: string | undefined, options: ExportPageOptions, command: Command) => {
      const ctx = contextFor(command, deps);
      if (options.resume === true && (ctx.options.force === true || options.force === true)) {
        throw new BridgeError("VALIDATION_FAILED", "--resume and --force are mutually exclusive.");
      }
      const scale = options.scale ?? DEFAULT_PNG_SCALE;
      if (!Number.isFinite(scale) || scale < 0.1 || scale > 4) {
        throw new BridgeError("VALIDATION_FAILED", "--scale must be between 0.1 and 4.");
      }
      const formats = parseFormatsOption(options.formats);
      const output = resolveUserPath(options.output, ctx.io.cwd);
      const source = await loadPlanSource(ctx, {
        pageSelector: page,
        allPages: false,
        offline: ctx.options.offline,
      });
      const plan = buildExportPlan({
        pages: source.pages,
        documentName: source.document.name,
        formats,
        pngScale: scale,
        ...(options.exclude === undefined ? {} : { exclude: options.exclude }),
      });

      if (options.dryRun === true) {
        ctx.out.detail(ctx.out.colors.bold("Export plan (dry run)"));
        printPlan(ctx, plan, output, source.source);
        ctx.emitSuccess({
          dryRun: true,
          output,
          document: source.document,
          source: source.source,
          plan: {
            items: plan.items,
            warnings: plan.warnings,
            expected: plan.expected,
            categoryCounts: plan.categoryCounts,
          },
        });
        deps.exit(0);
        return;
      }

      assertOfflineBatchAllowed(ctx, false);
      const cancellation = installCancellation(ctx);
      try {
        const result = await runBatch({
          ctx,
          plan,
          outputRoot: output,
          document: source.document,
          resume: options.resume === true,
          force: ctx.options.force === true || options.force === true,
          cancellation: cancellation.signal,
        });
        ctx.out.detail("");
        ctx.out.detail(
          `${result.manifest.counts.complete} complete, ${result.manifest.counts.partial} partial, ${result.manifest.counts.failed} failed, ${result.skipped} skipped.`,
        );
        ctx.out.info(`Manifest: ${result.manifestPath}`);
        ctx.out.info(`Index: ${result.indexPath}`);
        if (result.cancelled || result.exitCode !== 0) {
          const pageArgument = page === undefined ? "" : ` ${shellQuote(page)}`;
          ctx.out.warn(
            `Resume with: figbridge export-page${pageArgument} --output ${shellQuote(output)} --resume`,
          );
        }
        ctx.emitSuccess(batchData(result));
        deps.exit(result.exitCode);
        return;
      } finally {
        cancellation.dispose();
      }
    });
}
