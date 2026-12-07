import type { Command } from "commander";
import { renderTable } from "../output/table.js";
import { contextFor, loadOfflineState, type CommandDeps } from "./shared.js";

export function registerPages(program: Command, deps: CommandDeps): void {
  program
    .command("pages")
    .description("List the document's pages.")
    .action(async (_options: unknown, command: Command) => {
      const ctx = contextFor(command, deps);
      if (ctx.options.offline) {
        const { selection } = await loadOfflineState(ctx);
        const pages = selection.inventory.pages.map((page) => ({
          id: page.pageId,
          name: page.pageName,
          index: page.index,
        }));
        ctx.out.detail(
          renderTable(
            pages,
            [
              { header: "#", value: (page) => String(page.index + 1), align: "right" },
              { header: "ID", value: (page) => page.id },
              { header: "Name", value: (page) => page.name },
            ],
            ctx.out.colors,
          ),
        );
        ctx.emitSuccess({ pages, source: "cache", documentId: selection.documentId });
        deps.exit(0);
        return;
      }
      const api = await ctx.api();
      const pages = await api.getPages();
      ctx.setSource("live");
      ctx.out.detail(
        renderTable(
          pages,
          [
            { header: "#", value: (page) => String(page.index + 1), align: "right" },
            { header: "ID", value: (page) => page.id },
            { header: "Name", value: (page) => page.name },
            { header: "Current", value: (page) => (page.isCurrent === true ? "yes" : "") },
          ],
          ctx.out.colors,
        ),
      );
      ctx.emitSuccess({ pages, source: "live" });
      deps.exit(0);
      return;
    });
}
