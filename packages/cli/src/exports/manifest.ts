import fs from "node:fs/promises";
import path from "node:path";
import {
  DesignManifestSchema,
  MANIFEST_SCHEMA_VERSION,
  VERSION,
  type DesignManifest,
  type ManifestFile,
  type ManifestItem,
} from "@figbridge/shared";
import { readJsonFile, safeJoin, sha256File, writeJsonFileAtomic } from "@figbridge/shared/node";
import { isWithinRoot } from "@figbridge/shared/node";
import { relativePosix } from "../util/paths.js";

export const MANIFEST_FILENAME = "manifest.json";
export const DESIGN_INDEX_FILENAME = "DESIGN_INDEX.md";

export function manifestFilePath(outputRoot: string): string {
  return path.join(outputRoot, MANIFEST_FILENAME);
}

export function designIndexFilePath(outputRoot: string): string {
  return path.join(outputRoot, DESIGN_INDEX_FILENAME);
}

export async function loadManifest(
  outputRoot: string,
  warn: (message: string) => void,
): Promise<DesignManifest | null> {
  let raw: unknown;
  try {
    raw = await readJsonFile<unknown>(manifestFilePath(outputRoot));
  } catch {
    warn("The existing design manifest is not valid JSON; it will be replaced.");
    return null;
  }
  if (raw === null) return null;
  const parsed = DesignManifestSchema.safeParse(raw);
  if (!parsed.success) {
    warn("The existing design manifest failed validation; it will be replaced.");
    return null;
  }
  return parsed.data;
}

export async function writeManifest(outputRoot: string, manifest: DesignManifest): Promise<void> {
  await writeJsonFileAtomic(manifestFilePath(outputRoot), manifest, 0o644);
}

export function createManifest(input: {
  document: { localId: string; name: string };
  outputRoot: string;
  profile?: string;
  exportedAt: string;
}): DesignManifest {
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    generator: "figbridge",
    version: VERSION,
    exportedAt: input.exportedAt,
    document: input.document,
    ...(input.profile === undefined ? {} : { profile: input.profile }),
    outputRoot: input.outputRoot,
    counts: { total: 0, complete: 0, partial: 0, failed: 0, skipped: 0 },
    items: [],
    failures: [],
    warnings: [],
  };
}

export function recountManifest(manifest: DesignManifest, skipped = 0): void {
  const counts = { total: manifest.items.length, complete: 0, partial: 0, failed: 0, skipped };
  for (const item of manifest.items) {
    if (item.status === "complete") counts.complete += 1;
    else if (item.status === "partial") counts.partial += 1;
    else counts.failed += 1;
  }
  manifest.counts = counts;
}

export function mergeManifestItem(manifest: DesignManifest, item: ManifestItem): void {
  const index = manifest.items.findIndex((entry) => entry.id === item.id);
  if (index === -1) manifest.items.push(item);
  else manifest.items[index] = item;
  manifest.items.sort((left, right) => left.index - right.index);
  recountManifest(manifest, manifest.counts.skipped ?? 0);
}

/** Maps stable item ids to their previous design fingerprint. */
export function reuseFingerprints(manifest: DesignManifest | null): Record<string, string> {
  const result: Record<string, string> = {};
  if (manifest === null) return result;
  for (const item of manifest.items) {
    if (item.status === "complete" && /^[a-f0-9]{64}$/.test(item.fingerprint)) {
      result[item.id] = item.fingerprint;
    }
  }
  return result;
}

export interface VerifyResult {
  ok: boolean;
  missing: string[];
  mismatched: string[];
}

/** Verifies that every file recorded for an item still exists with the same bytes. */
export async function verifyManifestItem(
  outputRoot: string,
  item: ManifestItem,
): Promise<VerifyResult> {
  const missing: string[] = [];
  const mismatched: string[] = [];
  if (item.files.length === 0) {
    return { ok: false, missing: ["(no files recorded)"], mismatched };
  }
  for (const file of item.files) {
    const segments = file.path.split("/").filter((segment) => segment.length > 0);
    let absolute: string;
    try {
      absolute = safeJoin(outputRoot, ...segments);
    } catch {
      mismatched.push(file.path);
      continue;
    }
    if (!isWithinRoot(outputRoot, absolute)) {
      mismatched.push(file.path);
      continue;
    }
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stat = await fs.stat(absolute);
    } catch {
      missing.push(file.path);
      continue;
    }
    if (!stat.isFile() || stat.size !== file.size) {
      mismatched.push(file.path);
      continue;
    }
    try {
      const digest = await sha256File(absolute);
      if (digest !== file.sha256) mismatched.push(file.path);
    } catch {
      missing.push(file.path);
    }
  }
  return { ok: missing.length === 0 && mismatched.length === 0, missing, mismatched };
}

export interface FileToRecord {
  absolute: string;
  kind: string;
  mime?: string;
}

/** Hashes files and converts them to manifest-relative records. */
export async function recordFiles(
  outputRoot: string,
  files: ReadonlyArray<FileToRecord>,
): Promise<ManifestFile[]> {
  const output: ManifestFile[] = [];
  for (const file of files) {
    const stat = await fs.stat(file.absolute);
    if (!stat.isFile()) continue;
    const digest = await sha256File(file.absolute);
    output.push({
      path: relativePosix(outputRoot, file.absolute),
      kind: file.kind,
      sha256: digest,
      size: stat.size,
      ...(file.mime === undefined ? {} : { mime: file.mime }),
    });
  }
  return output.sort((left, right) => left.path.localeCompare(right.path));
}
