#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import process from "node:process";
import fs from "node:fs/promises";
import {
  BridgeError,
  PROTOCOL_VERSION,
  VERSION,
  FIGBRIDGE_HOME_ENV,
  isBridgeError,
} from "@figbridge/shared";
import { writeFileAtomic, writeJsonFileAtomic } from "@figbridge/shared/node";
import { createBridgeServer } from "./index.js";
import type { BridgeApp } from "./index.js";

export interface ServeArguments {
  host?: string;
  port?: number;
  home?: string;
  logLevel?: string;
  pretty?: boolean;
  help?: boolean;
  version?: boolean;
}

const USAGE = [
  "Usage: figbridge-server [options]",
  "",
  "Local FigBridge bridge server. Binds a loopback address only.",
  "",
  "Options:",
  "  --host <host>        Loopback host (default 127.0.0.1)",
  "  --port <port>        Port to bind; 0 picks a free port (default 3846)",
  "  --home <dir>         FigBridge home directory (default ~/.figbridge)",
  "  --log-level <level>  pino level: trace|debug|info|warn|error (default info)",
  "  --pretty             Pretty-print logs to stdout (optional, off by default)",
  "  --version            Print the server version",
  "  --help               Print this help",
  "",
  "Environment:",
  "  " + FIGBRIDGE_HOME_ENV + "        Default home directory",
  "  FIGBRIDGE_HOST        Default host",
  "  FIGBRIDGE_PORT        Default port",
  "  FIGBRIDGE_LOG_LEVEL   Default log level",
  "  FIGBRIDGE_LOG_PRETTY  Set to 1 to pretty-print stdout logs",
].join("\n");

/**
 * Parses CLI arguments without touching the environment, so the entry point and
 * tests share exactly one behaviour. Explicit flags win over environment values,
 * which are applied later by resolveConfig().
 */
export function parseServeArguments(argv: readonly string[]): ServeArguments {
  const parsed: ServeArguments = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;
    const [flag, inlineValue] = splitFlag(argument);
    const nextValue = (): string => {
      if (inlineValue !== undefined) return inlineValue;
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new BridgeError("BAD_REQUEST", `Missing value for ${flag}.`);
      }
      index += 1;
      return value;
    };

    switch (flag) {
      case "--host":
        parsed.host = nextValue();
        break;
      case "--port": {
        const value = nextValue();
        const port = Number.parseInt(value, 10);
        if (!Number.isInteger(port) || port < 0 || port > 65_535) {
          throw new BridgeError("BAD_REQUEST", `Invalid port: ${value}`);
        }
        parsed.port = port;
        break;
      }
      case "--home":
        parsed.home = nextValue();
        break;
      case "--log-level":
        parsed.logLevel = nextValue();
        break;
      case "--pretty":
        parsed.pretty = true;
        break;
      case "--help":
      case "-h":
        parsed.help = true;
        break;
      case "--version":
      case "-v":
        parsed.version = true;
        break;
      default:
        throw new BridgeError("BAD_REQUEST", `Unknown argument: ${argument}`);
    }
  }
  return parsed;
}

function splitFlag(argument: string): [string, string | undefined] {
  if (!argument.startsWith("--")) return [argument, undefined];
  const separator = argument.indexOf("=");
  if (separator === -1) return [argument, undefined];
  return [argument.slice(0, separator), argument.slice(separator + 1)];
}

export async function writeRuntimeFiles(bridge: BridgeApp): Promise<void> {
  const runtime = bridge.getRuntimeInfo();
  await writeJsonFileAtomic(bridge.paths.runtime, runtime, 0o600);
  await writeFileAtomic(bridge.paths.pidFile, `${runtime.pid}\n`, 0o600);
}

/**
 * Removes runtime.json and the pid file only when they still describe this
 * process, so a second server started later is never erased by an old one.
 */
export async function removeRuntimeFiles(bridge: BridgeApp, pid: number): Promise<void> {
  const runtime = await readJsonFileSafe(bridge.paths.runtime);
  if (runtime === null || runtime.pid === pid) {
    await removeQuietly(bridge.paths.runtime);
  }
  const pidFile = await readFileSafe(bridge.paths.pidFile);
  if (pidFile === null || Number.parseInt(pidFile.trim(), 10) === pid) {
    await removeQuietly(bridge.paths.pidFile);
  }
}

async function readJsonFileSafe(file: string): Promise<{ pid?: number } | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as { pid?: number }) : null;
  } catch {
    return null;
  }
}

async function readFileSafe(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, "utf8");
  } catch {
    return null;
  }
}

async function removeQuietly(file: string): Promise<void> {
  await fs.rm(file, { force: true }).catch(() => undefined);
}

async function main(): Promise<void> {
  let bridge: BridgeApp | null = null;
  let shuttingDown = false;

  const shutdown = async (reason: string, exitCode = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (bridge !== null) {
      process.stderr.write(`figbridge-server: ${reason}\n`);
      try {
        await bridge.close();
      } catch (error) {
        process.stderr.write(`figbridge-server: shutdown error: ${describe(error)}\n`);
        exitCode = 1;
      }
      await removeRuntimeFiles(bridge, process.pid);
    }
    process.exitCode = exitCode;
  };

  try {
    const args = parseServeArguments(process.argv.slice(2));
    if (args.help === true) {
      process.stdout.write(`${USAGE}\n`);
      return;
    }
    if (args.version === true) {
      process.stdout.write(`${VERSION} (protocol ${PROTOCOL_VERSION})\n`);
      return;
    }

    bridge = await createBridgeServer({
      ...(args.host === undefined ? {} : { host: args.host }),
      ...(args.port === undefined ? {} : { port: args.port }),
      ...(args.home === undefined ? {} : { home: args.home }),
      ...(args.logLevel === undefined ? {} : { logLevel: args.logLevel }),
      ...(args.pretty === undefined ? {} : { pretty: args.pretty }),
      onShutdownRequested: () => {
        void shutdown("shutdown requested by CLI");
      },
    });

    await bridge.listen();
    await writeRuntimeFiles(bridge);
    const runtime = bridge.getRuntimeInfo();
    process.stdout.write(`FigBridge server listening on ${runtime.url}\n`);
    process.stdout.write(`CLI token: ${bridge.cliTokenPath}\n`);
  } catch (error) {
    process.stderr.write(`figbridge-server: ${describe(error)}\n`);
    if (!isBridgeError(error) && error instanceof Error && error.stack !== undefined) {
      process.stderr.write(`${error.stack}\n`);
    }
    await shutdown("startup failed", 1);
    return;
  }

  process.on("SIGINT", () => {
    void shutdown("SIGINT received");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM received");
  });
  process.on("uncaughtException", (error) => {
    process.stderr.write(`figbridge-server: uncaught exception: ${describe(error)}\n`);
    void shutdown("uncaught exception", 1);
  });
  process.on("unhandledRejection", (reason) => {
    process.stderr.write(`figbridge-server: unhandled rejection: ${describe(reason)}\n`);
    void shutdown("unhandled rejection", 1);
  });
}

function describe(error: unknown): string {
  if (isBridgeError(error)) {
    return `[${error.code}] ${error.message}`;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isMainModule()) {
  void main();
}
