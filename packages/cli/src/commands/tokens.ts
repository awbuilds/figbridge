import path from "node:path";
import { BridgeError } from "@figbridge/shared";
import { generateTokens, writeFileAtomic, writeJsonFileAtomic } from "@figbridge/shared/node";
import type { Command } from "commander";
import { pathExists, resolveUserPath } from "../util/paths.js";
import { contextFor, requireOnline, type CommandDeps } from "./shared.js";

interface TokensOptions {
  output?: string;
  format?: string;
}

function countTokens(value: unknown): number {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return 0;
  const record = value as Record<string, unknown>;
  if ("$value" in record) return 1;
  return Object.values(record).reduce<number>((total, entry) => total + countTokens(entry), 0);
}

export function registerTokens(program: Command, deps: CommandDeps): void {
  program
    .command("tokens")
    .description("Generate design tokens (JSON, CSS, Markdown) from variables and styles.")
    .option("--output <dir>", "Output directory (default: current directory).")
    .option("--format <format>", "Write only json, css or md.")
    .action(async (options: TokensOptions, command: Command) => {
      const ctx = contextFor(command, deps);
      requireOnline(ctx, "tokens");
      const selected = options.format;
      if (selected !== undefined && !["json", "css", "md"].includes(selected)) {
        throw new BridgeError("VALIDATION_FAILED", "--format must be json, css or md.");
      }
      const api = await ctx.api();
      const [variables, styles] = await Promise.all([api.getVariables(), api.getStyles()]);
      const generated = generateTokens({
        variables: variables.variables,
        collections: variables.collections,
        styles: styles.styles,
      });
      const output = resolveUserPath(options.output ?? ".", ctx.io.cwd);
      const targets: Array<{ format: "json" | "css" | "md"; file: string }> = [];
      if (selected === undefined || selected === "json") {
        targets.push({ format: "json", file: path.join(output, "tokens.json") });
      }
      if (selected === undefined || selected === "css") {
        targets.push({ format: "css", file: path.join(output, "tokens.css") });
      }
      if (selected === undefined || selected === "md") {
        targets.push({ format: "md", file: path.join(output, "tokens.md") });
      }
      for (const target of targets) {
        if (!ctx.options.force && (await pathExists(target.file))) {
          throw new BridgeError(
            "VALIDATION_FAILED",
            `${target.file} already exists. Pass --force to overwrite it.`,
            { details: { output: target.file } },
          );
        }
      }
      for (const target of targets) {
        if (target.format === "json") {
          await writeJsonFileAtomic(target.file, generated.tokens, 0o644);
        } else if (target.format === "css") {
          await writeFileAtomic(target.file, generated.css, 0o644);
        } else {
          await writeFileAtomic(target.file, generated.markdown, 0o644);
        }
      }
      ctx.setSource("live");
      const total = countTokens(generated.tokens);
      ctx.out.success(
        `Generated ${total} token(s) and wrote ${targets.map((target) => target.file).join(", ")}.`,
      );
      for (const warning of generated.warnings) ctx.out.warn(warning);
      ctx.emitSuccess({
        tokens: generated.tokens,
        warnings: generated.warnings,
        files: targets.map((target) => target.file),
        count: total,
        source: "live",
      });
      deps.exit(0);
      return;
    });
}
