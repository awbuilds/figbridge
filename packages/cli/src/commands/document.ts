import type { Command } from "commander";
import { renderKeyValue, renderTable } from "../output/table.js";
import { contextFor, loadOfflineState, type CommandDeps } from "./shared.js";

export function registerDocument(program: Command, deps: CommandDeps): void {
  program
    .command("document")
    .description("Show the current Figma document and its pages.")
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
          renderKeyValue([
            ["Document", selection.documentName],
            ["Local id", selection.documentId],
            ["Pages", pages.length],
            ["Source", "cache"],
            ["Scanned", selection.cachedAt ?? selection.inventory.scannedAt],
          ]),
        );
        ctx.out.detail("");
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
        ctx.emitSuccess({
          documentId: selection.documentId,
          documentName: selection.documentName,
          pageCount: pages.length,
          pages,
          source: "cache",
          scannedAt: selection.cachedAt ?? selection.inventory.scannedAt,
        });
        deps.exit(0);
        return;
      }

      const api = await ctx.api();
      const document = await api.getDocument();
      ctx.setSource("live");
      ctx.meta.documentId = document.localId;
      ctx.out.detail(
        renderKeyValue([
          ["Document", document.name],
          ["Local id", document.localId],
          ["Pages", document.pageCount],
          ["Current page", `${document.currentPageName} (${document.currentPageId})`],
          ["Selection", document.selection.length],
          ["Editor", document.editorType],
          ["Plugin", document.pluginVersion],
        ]),
      );
      ctx.out.detail("");
      ctx.out.detail(
        renderTable(
          document.pages,
          [
            { header: "#", value: (page) => String(page.index + 1), align: "right" },
            { header: "ID", value: (page) => page.id },
            { header: "Name", value: (page) => page.name },
            { header: "Current", value: (page) => (page.isCurrent === true ? "yes" : "") },
          ],
          ctx.out.colors,
        ),
      );
      ctx.emitSuccess(document);
      deps.exit(0);
      return;
    });
}
