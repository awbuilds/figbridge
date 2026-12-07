import { BridgeError } from "@figbridge/shared";
import { sleep } from "@figbridge/shared/node";
import type { Command } from "commander";
import { ApiClient } from "../client/api.js";
import {
  isProcessAlive,
  readRuntimeInfo,
  removeRuntimeFiles,
  waitForProcessExit,
} from "../util/runtime.js";
import { contextFor, type CommandDeps } from "./shared.js";

async function healthResponds(baseUrl: string): Promise<boolean> {
  try {
    await new ApiClient({ baseUrl }).health({ timeoutMs: 800 });
    return true;
  } catch {
    return false;
  }
}

async function waitForShutdown(baseUrl: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await healthResponds(baseUrl))) return true;
    await sleep(200);
  }
  return !(await healthResponds(baseUrl));
}

export function registerStop(program: Command, deps: CommandDeps): void {
  program
    .command("stop")
    .description("Stop the local FigBridge server.")
    .action(async (_options: unknown, command: Command) => {
      const ctx = contextFor(command, deps);
      const baseUrl = ctx.options.server;
      const running = await healthResponds(baseUrl);
      let stopped = false;
      let usedPid = false;
      let forced = false;
      let pid: number | undefined;

      if (running) {
        try {
          const api = await ctx.api();
          await api.shutdown();
          stopped = await waitForShutdown(baseUrl, 6_000);
        } catch (error) {
          if (error instanceof BridgeError && error.code === "UNAUTHORIZED") {
            ctx.out.warn("No CLI token is available; falling back to the pid file.");
          } else if (error instanceof BridgeError && error.code === "SERVER_UNAVAILABLE") {
            stopped = true;
          } else {
            throw error;
          }
        }
      }

      const runtime = await readRuntimeInfo(ctx.paths);
      if (!stopped && runtime !== undefined) {
        pid = runtime.pid;
        if (isProcessAlive(pid)) {
          usedPid = true;
          try {
            process.kill(pid, "SIGTERM");
          } catch (error) {
            throw new BridgeError("INTERNAL", "Failed to stop the bridge process.", {
              details: { pid },
              cause: error,
            });
          }
          stopped = await waitForProcessExit(pid, 5_000);
          if (!stopped && isProcessAlive(pid)) {
            forced = true;
            try {
              process.kill(pid, "SIGKILL");
            } catch (error) {
              throw new BridgeError("INTERNAL", "Failed to force-stop the bridge process.", {
                details: { pid },
                cause: error,
              });
            }
            stopped = await waitForProcessExit(pid, 2_000);
            if (!stopped) {
              throw new BridgeError("INTERNAL", "The bridge process did not exit after SIGKILL.", {
                details: { pid },
              });
            }
          }
        } else {
          ctx.out.warn(`Removed a stale bridge pid file (pid ${pid} is not running).`);
        }
      }

      if (!stopped && running) {
        throw new BridgeError(
          "SERVER_UNAVAILABLE",
          `The bridge still responds at ${baseUrl}, but no pid was available to stop it.`,
          { details: { server: baseUrl } },
        );
      }

      await removeRuntimeFiles(ctx.paths);
      if (usedPid) {
        ctx.out.success(`Stopped the FigBridge server (pid ${pid ?? "unknown"}).`);
      } else if (running || stopped) {
        ctx.out.success("Stopped the FigBridge server.");
      } else {
        ctx.out.info("FigBridge is not running.");
      }

      if (forced) ctx.out.warn("The server ignored SIGTERM and was force-killed with SIGKILL.");
      ctx.emitSuccess({
        stopped: true,
        alreadyStopped: !running && !usedPid,
        wasRunning: running,
        ...(pid === undefined ? {} : { pid }),
        ...(usedPid ? { usedPidFile: true } : {}),
        ...(forced ? { forced: true } : {}),
      });
      deps.exit(0);
      return;
    });
}
