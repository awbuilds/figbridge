import { BridgeError, DEFAULT_PNG_SCALE } from "@figbridge/shared";
import {
  generateTokens,
  safeJoin,
  writeFileAtomic,
  writeJsonFileAtomic,
} from "@figbridge/shared/node";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { runBatch } from "../exports/batch.js";
import { parseFormatsOption } from "../exports/formats.js";
import { writeManifest } from "../exports/manifest.js";
import { buildExportPlan } from "../exports/plan.js";
import { loadProfile } from "../exports/profile.js";
import { ensureDirectory, resolveUserPath } from "../util/paths.js";
import { batchData } from "./export-page.js";
import { assertOfflineBatchAllowed, loadPlanSource, shellQuote } from "./plan-source.js";
import { printPlan } from "./plan-output.js";
import { contextFor, installCancellation, type CommandDeps } from "./shared.js";

interface ExportAllOptions {
  output: string;
  profile?: string;
  exclude?: string[];
  include?: string[];
  scale?: number;
  formats?: string;
  dryRun?: boolean;
  resume?: boolean;
  force?: boolean;
}

interface ExtraResult {
  files: string[];
  warnings: string[];
}

async function writeExtras(
  ctx: CliContext,
  output: string,
): Promise<{ tokens?: ExtraResult; components?: ExtraResult; prototype?: ExtraResult }> {
  const result: { tokens?: ExtraResult; components?: ExtraResult; prototype?: ExtraResult } = {};
  const api = await ctx.api();

  try {
    const [variables, styles] = await Promise.all([api.getVariables(), api.getStyles()]);
    const generated = generateTokens({
      variables: variables.variables,
      collections: variables.collections,
      styles: styles.styles,
    });
    const dir = safeJoin(output, "tokens");
    await ensureDirectory(dir);
    const files = [
      safeJoin(dir, "tokens.json"),
      safeJoin(dir, "tokens.css"),
      safeJoin(dir, "tokens.md"),
    ];
    await writeJsonFileAtomic(files[0] ?? "", generated.tokens, 0o644);
    await writeFileAtomic(files[1] ?? "", generated.css, 0o644);
    await writeFileAtomic(files[2] ?? "", generated.markdown, 0o644);
    result.tokens = { files, warnings: generated.warnings };
    ctx.out.info(`Wrote design tokens to ${dir}`);
    for (const warning of generated.warnings) ctx.out.warn(warning);
  } catch (error) {
    const message = `Tokens were skipped: ${error instanceof BridgeError ? error.message : String(error)}`;
    ctx.out.warn(message);
    result.tokens = { files: [], warnings: [message] };
  }

  try {
    const components = await api.getComponents();
    const dir = safeJoin(output, "components");
    await ensureDirectory(dir);
    const file = safeJoin(dir, "index.json");
    await writeJsonFileAtomic(
      file,
      { components: components.components, unsupported: components.unsupported ?? [] },
      0o644,
    );
    result.components = { files: [file], warnings: [] };
    ctx.out.info(`Wrote ${components.components.length} component(s) to ${file}`);
  } catch (error) {
    const message = `Components were skipped: ${error instanceof BridgeError ? error.message : String(error)}`;
    ctx.out.warn(message);
    result.components = { files: [], warnings: [message] };
  }

  try {
    const prototype = await api.getPrototype();
    const dir = safeJoin(output, "prototype");
    await ensureDirectory(dir);
    const file = safeJoin(dir, "index.json");
    await writeJsonFileAtomic(
      file,
      { prototype: prototype.prototype, unsupported: prototype.unsupported ?? [] },
      0o644,
    );
    result.prototype = { files: [file], warnings: [] };
    ctx.out.info(`Wrote prototype flows to ${file}`);
  } catch (error) {
    const message = `Prototype data was skipped: ${error instanceof BridgeError ? error.message : String(error)}`;
    ctx.out.warn(message);
    result.prototype = { files: [], warnings: [message] };
  }

  return result;
}

export function registerExportAll(program: Command, deps: CommandDeps): void {
  program
    .command("export-all")
    .description(
      "Export the whole document (optionally with an export profile) and write an index. Default: re-export every planned screen and overwrite its files; use --resume to skip verified screens or --force to ignore the previous manifest.",
    )
    .requiredOption("--output <dir>", "Output directory.")
    .option("--profile <file>", "Export profile JSON (categories, patterns, expected counts).")
    .option("--exclude <patterns...>", "Exclude screens by name, id, type or path glob.")
    .option("--include <patterns...>", "Only include screens matching these patterns.")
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
    .action(async (options: ExportAllOptions, command: Command) => {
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
      const loadedProfile =
        options.profile === undefined ? undefined : await loadProfile(options.profile, ctx.io.cwd);

      const source = await loadPlanSource(ctx, {
        allPages: true,
        refresh: true,
        offline: ctx.options.offline,
      });
      const plan = buildExportPlan({
        pages: source.pages,
        documentName: source.document.name,
        ...(loadedProfile === undefined ? {} : { profile: loadedProfile.profile }),
        formats,
        pngScale: scale,
        ...(options.exclude === undefined ? {} : { exclude: options.exclude }),
        ...(options.include === undefined ? {} : { include: options.include }),
      });

      if (options.dryRun === true) {
        ctx.out.detail(ctx.out.colors.bold("Document export plan (dry run)"));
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
      let result: Awaited<ReturnType<typeof runBatch>>;
      try {
        result = await runBatch({
          ctx,
          plan,
          outputRoot: output,
          document: source.document,
          ...(loadedProfile === undefined ? {} : { profileName: loadedProfile.profile.name }),
          resume: options.resume === true,
          force: ctx.options.force === true || options.force === true,
          cancellation: cancellation.signal,
        });
      } finally {
        cancellation.dispose();
      }

      const extras: {
        tokens?: ExtraResult;
        components?: ExtraResult;
        prototype?: ExtraResult;
      } = result.cancelled ? {} : await writeExtras(ctx, output);
      if (result.cancelled) {
        ctx.out.warn("Skipped tokens, components and prototype data after cancellation.");
      }
      const extraWarnings = [
        ...(extras.tokens?.warnings ?? []),
        ...(extras.components?.warnings ?? []),
        ...(extras.prototype?.warnings ?? []),
      ];
      for (const warning of extraWarnings) {
        if (!result.manifest.warnings.includes(warning)) result.manifest.warnings.push(warning);
      }
      await writeManifest(output, result.manifest);

      ctx.out.detail("");
      ctx.out.detail(
        `${result.manifest.counts.complete} complete, ${result.manifest.counts.partial} partial, ${result.manifest.counts.failed} failed, ${result.skipped} skipped.`,
      );
      ctx.out.info(`Manifest: ${result.manifestPath}`);
      ctx.out.info(`Index: ${result.indexPath}`);
      if (result.cancelled || result.exitCode !== 0) {
        const profileFlag =
          loadedProfile === undefined ? "" : ` --profile ${shellQuote(loadedProfile.path)}`;
        ctx.out.warn(
          `Resume with: figbridge export-all --output ${shellQuote(output)}${profileFlag} --resume`,
        );
      }
      ctx.emitSuccess({
        ...batchData(result),
        extras,
        ...(loadedProfile === undefined ? {} : { profile: loadedProfile.profile.name }),
      });
      deps.exit(result.exitCode);
      return;
    });
}
