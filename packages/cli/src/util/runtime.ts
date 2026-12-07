import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import { BridgeError } from "@figbridge/shared";
import { readJsonFile, writeJsonFileAtomic } from "@figbridge/shared/node";
import type { FigbridgePaths } from "@figbridge/shared/node";

export interface RuntimeInfo {
  pid: number;
  port: number;
  host?: string;
  version?: string;
  protocolVersion?: number;
  startedAt?: string;
}

function parseRuntime(value: unknown): RuntimeInfo | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const pid =
    typeof record.pid === "number" && Number.isInteger(record.pid) ? record.pid : undefined;
  const port =
    typeof record.port === "number" && Number.isInteger(record.port) ? record.port : undefined;
  if (pid === undefined || port === undefined) return undefined;
  return {
    pid,
    port,
    ...(typeof record.host === "string" ? { host: record.host } : {}),
    ...(typeof record.version === "string" ? { version: record.version } : {}),
    ...(typeof record.protocolVersion === "number"
      ? { protocolVersion: record.protocolVersion }
      : {}),
    ...(typeof record.startedAt === "string" ? { startedAt: record.startedAt } : {}),
  };
}

/** Synchronous variant used only for resolving the default server URL in a CLI process. */
export function readRuntimeInfoSync(paths: FigbridgePaths): RuntimeInfo | undefined {
  for (const file of [paths.runtime, paths.pidFile]) {
    try {
      const parsed = parseRuntime(JSON.parse(readFileSync(file, "utf8")) as unknown);
      if (parsed !== undefined) return parsed;
    } catch {
      // Missing or malformed runtime files are normal when no server is running.
    }
  }
  return undefined;
}

export async function readRuntimeInfo(paths: FigbridgePaths): Promise<RuntimeInfo | undefined> {
  for (const file of [paths.runtime, paths.pidFile]) {
    let raw: unknown;
    try {
      raw = await readJsonFile<unknown>(file);
    } catch {
      continue;
    }
    const parsed = parseRuntime(raw);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

export async function writePidFile(paths: FigbridgePaths, info: RuntimeInfo): Promise<void> {
  try {
    await writeJsonFileAtomic(paths.pidFile, info);
  } catch (error) {
    throw new BridgeError("INTERNAL", "Failed to write the bridge pid file.", {
      details: { target: paths.pidFile },
      cause: error,
    });
  }
}

export async function removeRuntimeFiles(paths: FigbridgePaths): Promise<void> {
  await Promise.all([
    fs.rm(paths.pidFile, { force: true }).catch(() => undefined),
    fs.rm(paths.runtime, { force: true }).catch(() => undefined),
  ]);
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return !isProcessAlive(pid);
}
