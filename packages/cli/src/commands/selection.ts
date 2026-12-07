import type { Command } from "commander";
import { renderTable } from "../output/table.js";
import { contextFor, requireOnline, type CommandDeps } from "./shared.js";

export function registerSelection(program: Command, deps: CommandDeps): void {
  program
    .command("selection")
    .description("Show the current Figma selection.")
    .action(async (_options: unknown, command: Command) => {
      const ctx = contextFor(command, deps);
      requireOnline(ctx, "selection");
      const api = await ctx.api();
      const selection = await api.getSelection();
      ctx.setSource("live");
      if (selection.nodes.length === 0) {
        ctx.out.info(`Nothing is selected on page "${selection.pageName}".`);
      } else {
        ctx.out.detail(
          renderTable(
            selection.nodes,
            [
              { header: "Name", value: (node) => node.name, maxWidth: 36 },
              { header: "Type", value: (node) => node.type },
              {
                header: "Size",
                value: (node) => `${Math.round(node.width ?? 0)}×${Math.round(node.height ?? 0)}`,
              },
              { header: "ID", value: (node) => node.id },
            ],
            ctx.out.colors,
          ),
        );
      }
      ctx.emitSuccess({ ...selection, source: "live" });
      deps.exit(0);
      return;
    });
}
