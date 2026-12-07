import { BridgeError } from "@figbridge/shared";
import type { Command } from "commander";
import { formatIsoShort } from "../output/human.js";
import { renderTable } from "../output/table.js";
import { confirmAction } from "../util/confirm.js";
import { assertSessionId } from "../util/ids.js";
import { contextFor, type CommandDeps } from "./shared.js";

export function registerSessions(program: Command, deps: CommandDeps): void {
  const sessions = program
    .command("sessions")
    .description("List plugin sessions, or revoke one with 'sessions revoke <id>'.")
    .action(async (_options: unknown, command: Command) => {
      const ctx = contextFor(command, deps);
      const api = await ctx.api();
      const list = await api.listSessions();
      ctx.setSource("live");
      if (list.length === 0) {
        ctx.out.info("No plugin sessions are paired.");
      } else {
        ctx.out.detail(
          renderTable(
            list,
            [
              { header: "ID", value: (session) => session.id },
              { header: "State", value: (session) => session.state },
              { header: "Document", value: (session) => session.documentName, maxWidth: 28 },
              { header: "Page", value: (session) => session.currentPageName, maxWidth: 18 },
              { header: "Plugin", value: (session) => session.pluginVersion },
              { header: "Connected", value: (session) => formatIsoShort(session.connectedAt) },
              { header: "Last seen", value: (session) => formatIsoShort(session.lastSeenAt) },
            ],
            ctx.out.colors,
          ),
        );
      }
      ctx.emitSuccess({ sessions: list });
      deps.exit(0);
      return;
    });

  sessions
    .command("revoke <id>")
    .description("Revoke one plugin session.")
    .option("--yes", "Skip the confirmation prompt.", false)
    .action(async (id: string, options: { yes?: boolean }, command: Command) => {
      const ctx = contextFor(command, deps);
      const sessionId = assertSessionId(id);
      const confirmed = await confirmAction(ctx, `Revoke session ${sessionId}?`, {
        yes: options.yes === true,
        destructive: true,
      });
      if (!confirmed) {
        throw new BridgeError("BAD_REQUEST", "Session revocation cancelled.");
      }
      const api = await ctx.api();
      await api.revokeSession(sessionId);
      ctx.out.success(`Revoked session ${sessionId}.`);
      ctx.emitSuccess({ revoked: true, sessionId });
      deps.exit(0);
      return;
    });
}
