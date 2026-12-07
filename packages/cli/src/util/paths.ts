import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BridgeError } from "@figbridge/shared";
import { isWithinRoot, safeJoin, sanitizeFilename } from "@figbridge/shared/node";

export function expandHome(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

export function resolveUserPath(input: string, cwd: string): string {
  return path.resolve(cwd, expandHome(input));
}

export function relativePosix(root: string, target: string): string {
  return path.relative(root, target).split(path.sep).join("/");
}

export function assertWithinRoot(root: string, target: string): void {
  if (!isWithinRoot(root, target)) {
    throw new BridgeError("PATH_UNSAFE", "Refusing to write outside the output directory.", {
      details: { root, target },
    });
  }
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(target: string): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export async function directoryHasEntries(target: string): Promise<boolean> {
  try {
    const entries = await fs.readdir(target);
    return entries.length > 0;
  } catch {
    return false;
  }
}

export async function ensureDirectory(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o755 });
}

/**
 * Prepares an export directory. Existing non-empty directories are only
 * replaced when --force was supplied; otherwise the user must choose a new
 * path or opt in explicitly.
 */
export async function prepareOutputDirectory(dir: string, force: boolean): Promise<void> {
  const exists = await pathExists(dir);
  if (exists && (await isDirectory(dir))) {
    const populated = await directoryHasEntries(dir);
    if (populated && !force) {
      throw new BridgeError(
        "VALIDATION_FAILED",
        `Output directory "${dir}" is not empty. Pass --force to overwrite it.`,
        { details: { output: dir } },
      );
    }
    if (force && populated) {
      assertSafeOutputRoot(dir);
      await fs.rm(dir, { recursive: true, force: true });
    }
  } else if (exists) {
    throw new BridgeError("VALIDATION_FAILED", `Output path "${dir}" is a file.`, {
      details: { output: dir },
    });
  }
  await ensureDirectory(dir);
}

function isAncestorOrSame(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent + path.sep);
}

/** Refuses a destructive --force delete of home, cwd, a filesystem root or their ancestors. */
export function assertSafeOutputRoot(dir: string): void {
  const resolved = path.resolve(dir);
  const home = path.resolve(os.homedir());
  const cwd = path.resolve(process.cwd());
  const filesystemRoot = path.parse(resolved).root;
  if (
    resolved === filesystemRoot ||
    isAncestorOrSame(resolved, home) ||
    isAncestorOrSame(resolved, cwd)
  ) {
    throw new BridgeError(
      "VALIDATION_FAILED",
      `Refusing to recursively delete "${resolved}" with --force. Choose a project export directory.`,
      { details: { output: resolved, home, cwd } },
    );
  }
}

export function screenDirCandidate(root: string, ...segments: string[]): string {
  return safeJoin(root, ...segments);
}

export function safeFileStem(input: string, fallback = "screen"): string {
  return sanitizeFilename(input, { fallback, maxLength: 60 });
}
