import { createHash, randomBytes } from "node:crypto";
import type { Dirent } from "node:fs";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { BridgeError } from "../errors.js";

export async function ensureDirSecure(dir: string, mode = 0o700): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode });
  try {
    await fs.chmod(dir, mode);
  } catch {
    // chmod is not supported on every platform/filesystem. Directory creation
    // still succeeded; permission tightening is best effort outside POSIX.
  }
}

export async function ensureFigbridgeLayout(home: string): Promise<void> {
  const { getFigbridgePaths } = await import("./paths.js");
  const paths = getFigbridgePaths(home);
  await ensureDirSecure(paths.home);
  await Promise.all([
    ensureDirSecure(paths.state),
    ensureDirSecure(paths.cache),
    ensureDirSecure(paths.logs),
    ensureDirSecure(paths.run),
  ]);
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export async function fileSize(target: string): Promise<number> {
  const stat = await fs.stat(target);
  return stat.size;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const hash = createHash("sha256");
  hash.update(input);
  return hash.digest("hex");
}

export async function sha256File(target: string): Promise<string> {
  const hash = createHash("sha256");
  const handle = await fs.open(target, "r");
  try {
    const stream = handle.createReadStream();
    for await (const chunk of stream) {
      hash.update(chunk as Buffer);
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

export async function writeFileAtomic(
  target: string,
  data: string | Uint8Array,
  mode = 0o600,
): Promise<void> {
  const dir = path.dirname(target);
  await ensureDirSecure(dir);
  const temp = path.join(dir, `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(temp, "wx", mode);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await fs.rename(temp, target);
    try {
      await fs.chmod(target, mode);
    } catch {
      // Best effort on platforms without POSIX permissions.
    }
  } catch (error) {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw new BridgeError("INTERNAL", "Failed to write file atomically.", {
      details: { target },
      cause: error,
    });
  }
}

export async function writeJsonFileAtomic(
  target: string,
  value: unknown,
  mode = 0o600,
): Promise<void> {
  await writeFileAtomic(target, `${JSON.stringify(value, null, 2)}\n`, mode);
}

export async function readJsonFile<T>(target: string): Promise<T | null> {
  let raw: string;
  try {
    raw = await fs.readFile(target, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new BridgeError("INTERNAL", "Failed to read JSON file.", {
      details: { target },
      cause: error,
    });
  }
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    throw new BridgeError("CACHE_CORRUPT", "JSON file is corrupt.", {
      details: { target },
      cause: error,
    });
  }
}

export async function readJsonFileOrDefault<T>(target: string, fallback: T): Promise<T> {
  try {
    const value = await readJsonFile<T>(target);
    return value ?? fallback;
  } catch (error) {
    if (error instanceof BridgeError && error.code === "CACHE_CORRUPT") return fallback;
    throw error;
  }
}

export async function removePath(target: string): Promise<void> {
  await fs.rm(target, { recursive: true, force: true });
}

export async function listDirectory(target: string): Promise<string[]> {
  try {
    return await fs.readdir(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function directorySize(target: string): Promise<number> {
  let total = 0;
  let entries: Dirent[];
  try {
    entries = await fs.readdir(target, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  for (const entry of entries) {
    const child = path.join(target, entry.name);
    if (entry.isDirectory()) {
      total += await directorySize(child);
    } else if (entry.isFile()) {
      try {
        const stat = await fs.stat(child);
        total += stat.size;
      } catch {
        // A file may disappear while the cache is being measured.
      }
    }
  }
  return total;
}

export async function copyFileAtomic(source: string, target: string, mode = 0o600): Promise<void> {
  const dir = path.dirname(target);
  await ensureDirSecure(dir);
  const temp = path.join(dir, `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  try {
    await fs.copyFile(source, temp);
    try {
      await fs.chmod(temp, mode);
    } catch {
      // Best effort.
    }
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw new BridgeError("INTERNAL", "Failed to copy file atomically.", {
      details: { source, target },
      cause: error,
    });
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function nowIso(): string {
  return new Date().toISOString();
}
