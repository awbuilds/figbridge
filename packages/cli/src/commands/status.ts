import type { Command } from "commander";
import { formatBytesHuman, formatIsoShort } from "../output/human.js";
import { renderKeyValue, renderTable } from "../output/table.js";
import { contextFor, type CommandDeps } from "./shared.js";

export function registerStatus(program: Command, deps: CommandDeps): void {
  program
    .command("status")
    .description("Show server, session, cache and pairing status.")
    .action(async (_options: unknown, command: Command) => {
      const ctx = contextFor(command, deps);
      const api = await ctx.api();
      const status = await api.status();
      ctx.setSource("live");
      ctx.meta.documentId = status.sessions[0]?.documentId;

      ctx.out.detail(
        renderKeyValue([
          ["Server", `${status.name} ${status.version} (protocol ${status.protocolVersion})`],
          ["URL", ctx.options.server],
          ["Port", status.port],
          ["Uptime", `${Math.round(status.uptimeSeconds)}s`],
          ["Sessions", status.sessions.length],
          [
            "Cache",
            `${formatBytesHuman(status.cache.totalBytes)} across ${status.cache.documentCount} document(s)`,
          ],
          [
            "Pairing",
            status.pairing.available
              ? `code available until ${formatIsoShort(status.pairing.expiresAt)}`
              : "no active pairing code",
          ],
        ]),
      );

      if (status.sessions.length > 0) {
        ctx.out.detail("");
        ctx.out.detail(ctx.out.colors.bold("Sessions"));
        ctx.out.detail(
          renderTable(
            status.sessions,
            [
              { header: "ID", value: (session) => session.id },
              { header: "State", value: (session) => session.state },
              { header: "Document", value: (session) => session.documentName, maxWidth: 28 },
              { header: "Page", value: (session) => session.currentPageName, maxWidth: 20 },
              { header: "Plugin", value: (session) => session.pluginVersion },
              { header: "Last seen", value: (session) => formatIsoShort(session.lastSeenAt) },
            ],
            ctx.out.colors,
          ),
        );
      }

      if (status.cache.documents.length > 0) {
        ctx.out.detail("");
        ctx.out.detail(ctx.out.colors.bold("Cache"));
        ctx.out.detail(
          renderTable(
            status.cache.documents,
            [
              { header: "Document", value: (document) => document.documentName, maxWidth: 30 },
              { header: "ID", value: (document) => document.documentId },
              {
                header: "Size",
                value: (document) => formatBytesHuman(document.bytes),
                align: "right",
              },
              {
                header: "Artifacts",
                value: (document) => String(document.artifactCount),
                align: "right",
              },
              {
                header: "Entries",
                value: (document) => String(document.entryCount),
                align: "right",
              },
              { header: "Updated", value: (document) => formatIsoShort(document.updatedAt) },
            ],
            ctx.out.colors,
          ),
        );
      }

      ctx.out.detail("");
      ctx.out.detail(
        renderKeyValue([
          ["Queue limit", status.limits.maxQueueSize],
          ["Job timeout", `${status.limits.jobTimeoutMs} ms`],
          ["Poll timeout", `${status.limits.pollTimeoutMs} ms`],
          ["Max artifact", formatBytesHuman(status.limits.maxArtifactBytes)],
        ]),
      );

      ctx.emitSuccess(status);
      deps.exit(0);
      return;
    });
}
