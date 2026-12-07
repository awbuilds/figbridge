import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { BridgeError, DEFAULT_SERVER_PORT, PROTOCOL_VERSION, VERSION } from "@figbridge/shared";
import { ensureFigbridgeLayout, sleep } from "@figbridge/shared/node";
import type { Command } from "commander";
import { ApiClient } from "../client/api.js";
import { contextFor, type CommandDeps } from "./shared.js";
import { normalizeServerUrl } from "../client/url.js";
import { readRuntimeInfo, removeRuntimeFiles, writePidFile } from "../util/runtime.js";
import { nowIso } from "../util/time.js";

interface StartOptions {
  port?: number;
  foreground?: boolean;
  logLevel?: string;
  pretty?: boolean;
}

const HEALTH_WAIT_MS = 10_000;

function resolveServePath(): string {
  const require = createRequire(import.meta.url);
  try {
    return require.resolve("@figbridge/bridge-server/serve");
  } catch {
    throw new BridgeError(
      "SERVER_UNAVAILABLE",
      "The bridge server build is missing. Run `npm run build:server` from the FigBridge repository.",
    );
  }
}

function serverEnvironment(
  base: NodeJS.ProcessEnv,
  home: string,
  port: number,
  logLevel: string,
  pretty: boolean,
): NodeJS.ProcessEnv {
  return {
    ...base,
    FIGBRIDGE_HOME: home,
    FIGBRIDGE_PORT: String(port),
    FIGBRIDGE_LOG_LEVEL: logLevel,
    FIGBRIDGE_LOG_PRETTY: pretty ? "1" : "0",
  };
}

async function waitForSpawn(child: ChildProcess): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", (error) => reject(error));
  });
}

async function waitForHealth(
  baseUrl: string,
  child: ChildProcess | undefined,
  timeoutMs: number,
): Promise<{ version: string; protocolVersion?: number } | undefined> {
  const client = new ApiClient({ baseUrl, timeoutMs: 1_000 });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child !== undefined && child.exitCode !== null) return undefined;
    try {
      const health = await client.health({ timeoutMs: 1_000 });
      return {
        version: health.version,
        ...(health.protocolVersion === undefined
          ? {}
          : { protocolVersion: health.protocolVersion }),
      };
    } catch {
      await sleep(250);
    }
  }
  return undefined;
}

export function registerStart(program: Command, deps: CommandDeps): void {
  program
    .command("start")
    .description("Start the local FigBridge server (daemon by default).")
    .option("--port <port>", "Loopback port to listen on (default 3846).", (value) => Number(value))
    .option("--foreground", "Run in the foreground and forward SIGINT/SIGTERM.", false)
    .option("--log-level <level>", "Server log level (trace, debug, info, warn, error).", "info")
    .option("--pretty", "Ask the server to pretty-print its logs.", false)
    .action(async (options: StartOptions, command: Command) => {
      const ctx = contextFor(command, deps);
      const port =
        options.port ??
        (ctx.io.env.FIGBRIDGE_PORT !== undefined
          ? Number(ctx.io.env.FIGBRIDGE_PORT)
          : DEFAULT_SERVER_PORT);
      if (!Number.isInteger(port) || port < 1 || port > 65_535) {
        throw new BridgeError("VALIDATION_FAILED", `Invalid port "${String(options.port)}".`);
      }
      const baseUrl = normalizeServerUrl(`http://127.0.0.1:${port}`);
      const warnings: string[] = [];
      if (port !== DEFAULT_SERVER_PORT) {
        warnings.push(
          `The development plugin manifest is pinned to http://localhost:${DEFAULT_SERVER_PORT}; using port ${port} requires updating packages/figma-plugin/manifest.json.`,
        );
        ctx.out.warn(warnings[0] ?? "");
      }

      const healthUrl = new ApiClient({ baseUrl });
      try {
        const existing = await healthUrl.health({ timeoutMs: 1_000 });
        if (existing.name !== "FigBridge" || existing.protocolVersion !== PROTOCOL_VERSION) {
          throw new BridgeError(
            "SERVER_UNAVAILABLE",
            `Port ${port} is occupied by a process that is not this FigBridge server.`,
          );
        }
        const token = await ctx.token();
        if (token === undefined) {
          throw new BridgeError(
            "SERVER_UNAVAILABLE",
            `Port ${port} answers, but no CLI token is available to verify it. Stop the other process and retry.`,
          );
        }
        const verified = new ApiClient({ baseUrl, token, timeoutMs: 1_500 });
        const status = await verified.status();
        if (status.name !== "FigBridge" || status.protocolVersion !== PROTOCOL_VERSION) {
          throw new BridgeError(
            "SERVER_UNAVAILABLE",
            `Port ${port} is occupied by a process that is not this FigBridge server.`,
          );
        }
        const runtime = await readRuntimeInfo(ctx.paths);
        ctx.out.success(
          `FigBridge is already running at ${baseUrl} (v${existing.version}${
            runtime === undefined ? "" : `, pid ${runtime.pid}`
          }).`,
        );
        ctx.emitSuccess({
          url: normalizeServerUrl(`http://127.0.0.1:${runtime?.port ?? port}`),
          version: existing.version,
          protocolVersion: existing.protocolVersion ?? PROTOCOL_VERSION,
          alreadyRunning: true,
          port: runtime?.port ?? port,
          ...(runtime === undefined ? {} : { pid: runtime.pid }),
          ...(warnings.length === 0 ? {} : { warnings }),
        });
        deps.exit(0);
        return;
      } catch {
        // Not running yet; continue with startup.
      }

      const servePath = resolveServePath();
      await ensureFigbridgeLayout(ctx.home);
      const logFile = ctx.paths.logFile;
      const logLevel = options.logLevel ?? "info";
      const env = serverEnvironment(ctx.io.env, ctx.home, port, logLevel, options.pretty === true);

      if (options.foreground === true) {
        ctx.out.info(`Starting FigBridge in the foreground on ${baseUrl} (Ctrl+C to stop)…`);
        const child = spawn(process.execPath, [servePath], {
          env,
          stdio: "inherit",
          windowsHide: true,
        });
        try {
          await waitForSpawn(child);
        } catch (error) {
          throw new BridgeError(
            "SERVER_UNAVAILABLE",
            "Failed to start the bridge server process.",
            {
              cause: error,
            },
          );
        }
        const pid = child.pid;
        if (pid !== undefined) {
          await writePidFile(ctx.paths, {
            pid,
            port,
            host: "127.0.0.1",
            version: VERSION,
            protocolVersion: PROTOCOL_VERSION,
            startedAt: nowIso(),
          });
        }
        const forward = (signal: NodeJS.Signals): void => {
          child.kill(signal);
        };
        const onSigint = (): void => forward("SIGINT");
        const onSigterm = (): void => forward("SIGTERM");
        process.on("SIGINT", onSigint);
        process.on("SIGTERM", onSigterm);
        const code = await new Promise<number>((resolve, reject) => {
          child.once("error", (error) => reject(error));
          child.once("close", (exitCode, signal) => resolve(exitCode ?? (signal === null ? 1 : 0)));
        }).finally(() => {
          process.off("SIGINT", onSigint);
          process.off("SIGTERM", onSigterm);
        });
        await fs.rm(ctx.paths.pidFile, { force: true }).catch(() => undefined);
        ctx.emitSuccess({ url: baseUrl, foreground: true, exitCode: code });
        deps.exit(code);
        return;
      }

      const logHandle = await fs.open(logFile, "a", 0o600);
      let child: ChildProcess;
      try {
        child = spawn(process.execPath, [servePath], {
          env,
          detached: true,
          stdio: ["ignore", logHandle.fd, logHandle.fd],
          windowsHide: true,
        });
        await waitForSpawn(child);
      } finally {
        await logHandle.close().catch(() => undefined);
      }
      child.unref();

      const pid = child.pid;
      if (pid === undefined) {
        throw new BridgeError(
          "SERVER_UNAVAILABLE",
          "The bridge server did not expose a process id.",
        );
      }
      await writePidFile(ctx.paths, {
        pid,
        port,
        host: "127.0.0.1",
        version: VERSION,
        protocolVersion: PROTOCOL_VERSION,
        startedAt: nowIso(),
      });

      const health = await waitForHealth(baseUrl, child, HEALTH_WAIT_MS);
      if (health === undefined) {
        try {
          child.kill("SIGTERM");
        } catch {
          // The process may already be gone.
        }
        await removeRuntimeFiles(ctx.paths).catch(() => undefined);
        throw new BridgeError(
          "SERVER_UNAVAILABLE",
          `The bridge did not become healthy within ${HEALTH_WAIT_MS / 1000} seconds. See ${logFile}.`,
          { details: { logFile, port } },
        );
      }

      const runtime = await readRuntimeInfo(ctx.paths);
      const actualPort = runtime?.port ?? port;
      const url = normalizeServerUrl(`http://127.0.0.1:${actualPort}`);
      ctx.out.success(
        `FigBridge ${health.version} is running at ${url} (pid ${pid}). Logs: ${logFile}`,
      );
      ctx.out.info(
        'Next: run "figbridge connect" and enter the code in the Figma development plugin.',
      );
      ctx.emitSuccess({
        url,
        version: health.version,
        protocolVersion: health.protocolVersion ?? PROTOCOL_VERSION,
        pid,
        port: actualPort,
        alreadyRunning: false,
        logFile,
        ...(warnings.length === 0 ? {} : { warnings }),
      });
      deps.exit(0);
      return;
    });
}
