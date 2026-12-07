import type { Command } from "commander";
import { formatIsoShort } from "../output/human.js";
import { renderKeyValue } from "../output/table.js";
import { contextFor, type CommandDeps } from "./shared.js";

export function pairingInstructions(code: string): string[] {
  return [
    "Open Figma Desktop and the file you want to read.",
    'Open the development plugin: Plugins -> Development -> "FigBridge — Local".',
    `Enter the pairing code ${code} in the plugin and approve the connection.`,
    "Run: figbridge status",
  ];
}

export function registerConnect(program: Command, deps: CommandDeps): void {
  program
    .command("connect")
    .description("Create a one-time pairing code for the Figma development plugin.")
    .option("--label <label>", "Optional label for this pairing session.")
    .action(async (options: { label?: string }, command: Command) => {
      const ctx = contextFor(command, deps);
      const api = await ctx.api();
      const pairing = await api.createPairingCode(options.label);
      const instructions = pairingInstructions(pairing.code);
      ctx.setSource("live");

      ctx.out.detail(ctx.out.colors.bold("FigBridge pairing code"));
      ctx.out.detail("");
      ctx.out.detail(`    ${ctx.out.colors.bold(ctx.out.colors.cyan(pairing.code))}`);
      ctx.out.detail("");
      ctx.out.detail(
        renderKeyValue([
          ["Expires", `${formatIsoShort(pairing.expiresAt)} (single use, 10 minutes)`],
          ["Server", ctx.options.server],
        ]),
      );
      ctx.out.detail("");
      ctx.out.detail(ctx.out.colors.bold("In Figma"));
      instructions.forEach((instruction, index) => {
        ctx.out.detail(`  ${index + 1}. ${instruction}`);
      });

      ctx.emitSuccess({
        code: pairing.code,
        expiresAt: pairing.expiresAt,
        instructions,
        server: ctx.options.server,
      });
      deps.exit(0);
      return;
    });
}
