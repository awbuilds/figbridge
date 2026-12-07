import { BridgeError } from "@figbridge/shared";
import type { Command } from "commander";
import { confirmAction } from "../util/confirm.js";
import { contextFor, type CommandDeps } from "./shared.js";

function countFrom(value: unknown, keys: string[]): number {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return 0;
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    const entry = record[key];
    if (typeof entry === "number" && Number.isFinite(entry)) return entry;
    if (Array.isArray(entry)) return entry.length;
  }
  for (const nestedKey of ["revoked", "counts"]) {
    const nested = record[nestedKey];
    if (nested !== null && typeof nested === "object" && !Array.isArray(nested)) {
      const nestedCount = countFrom(nested, keys);
      if (nestedCount > 0) return nestedCount;
    }
  }
  return 0;
}

export function registerDisconnect(program: Command, deps: CommandDeps): void {
  program
    .command("disconnect")
    .description("Revoke every paired device and session (true disconnect).")
    .option("--yes", "Skip the confirmation prompt.", false)
    .action(async (options: { yes?: boolean }, command: Command) => {
      const ctx = contextFor(command, deps);
      const confirmed = await confirmAction(
        ctx,
        "Revoke every paired device and session? The plugin will need a new pairing code.",
        { yes: options.yes === true, destructive: true },
      );
      if (!confirmed) {
        throw new BridgeError("BAD_REQUEST", "Disconnect cancelled.");
      }
      const api = await ctx.api();
      const raw = await api.revokeAllDevices();
      const revokedDevices = countFrom(raw, ["revokedDevices", "devices", "deviceCount"]);
      const revokedSessions = countFrom(raw, ["revokedSessions", "sessions", "sessionCount"]);
      ctx.out.success(`Revoked ${revokedDevices} device(s) and ${revokedSessions} session(s).`);
      ctx.emitSuccess({ revokedDevices, revokedSessions });
      deps.exit(0);
      return;
    });
}
