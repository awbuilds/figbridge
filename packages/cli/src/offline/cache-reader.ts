import fs from "node:fs/promises";
import path from "node:path";
import {
  CacheDocumentIndexSchema,
  DOCUMENT_ID_PATTERN,
  type CacheArtifact,
  type CacheDocumentIndex,
  type CacheEntry,
  type DocumentInventory,
} from "@figbridge/shared";
import {
  getDocumentArtifactPath,
  getDocumentCachePaths,
  listDirectory,
  readJsonFile,
  sha256File,
  type DocumentCachePaths,
} from "@figbridge/shared/node";
import { parseInventory } from "./inventory.js";

export interface LoadedCacheDocument {
  documentId: string;
  documentName: string;
  index: CacheDocumentIndex;
  paths: DocumentCachePaths;
  inventory?: DocumentInventory;
  inventoryScannedAt?: string;
}

export interface OfflineCache {
  home: string;
  documents: LoadedCacheDocument[];
  warnings: string[];
}

async function loadInventorySnapshot(
  paths: DocumentCachePaths,
): Promise<{ inventory?: DocumentInventory; scannedAt?: string; warnings: string[] }> {
  const warnings: string[] = [];
  const names = await listDirectory(paths.snapshots);
  const candidates = names.filter((name) => name.endsWith(".json")).sort();
  const preferred = candidates.includes("inventory.json")
    ? ["inventory.json", ...candidates.filter((name) => name !== "inventory.json")]
    : candidates;
  for (const name of preferred) {
    const file = path.join(paths.snapshots, name);
    let raw: unknown;
    try {
      raw = await readJsonFile<unknown>(file);
    } catch {
      warnings.push(`Ignored a corrupt inventory snapshot at ${file}.`);
      continue;
    }
    const inventory = parseInventory(raw);
    if (inventory === undefined) {
      warnings.push(`Ignored an unrecognised inventory snapshot at ${file}.`);
      continue;
    }
    let scannedAt = inventory.scannedAt;
    if (scannedAt.length === 0) {
      try {
        const stat = await fs.stat(file);
        scannedAt = stat.mtime.toISOString();
      } catch {
        scannedAt = "";
      }
    }
    return {
      inventory,
      ...(scannedAt.length === 0 ? {} : { scannedAt }),
      warnings,
    };
  }
  return { warnings };
}

/** Loads every valid document cache index and its latest inventory snapshot. */
export async function loadOfflineCache(home: string): Promise<OfflineCache> {
  const cacheRoot = path.join(home, "cache");
  const warnings: string[] = [];
  const documents: LoadedCacheDocument[] = [];
  const entries = await listDirectory(cacheRoot);
  for (const entry of entries.sort()) {
    if (!DOCUMENT_ID_PATTERN.test(entry)) continue;
    const paths = getDocumentCachePaths(home, entry);
    let raw: unknown;
    try {
      raw = await readJsonFile<unknown>(paths.index);
    } catch {
      warnings.push(`Ignored a corrupt cache index for ${entry}.`);
      continue;
    }
    if (raw === null) {
      warnings.push(`Cache directory ${entry} has no index.json; ignored.`);
      continue;
    }
    const parsed = CacheDocumentIndexSchema.safeParse(raw);
    if (!parsed.success) {
      warnings.push(`Cache index for ${entry} failed validation; ignored.`);
      continue;
    }
    const inventory = await loadInventorySnapshot(paths);
    warnings.push(...inventory.warnings);
    documents.push({
      documentId: parsed.data.documentId,
      documentName: parsed.data.documentName,
      index: parsed.data,
      paths,
      ...(inventory.inventory === undefined ? {} : { inventory: inventory.inventory }),
      ...(inventory.scannedAt === undefined ? {} : { inventoryScannedAt: inventory.scannedAt }),
    });
  }
  documents
    .sort((left, right) => left.index.updatedAt.localeCompare(right.index.updatedAt))
    .reverse();
  return { home, documents, warnings };
}

export interface ArtifactLookup {
  nodeId: string;
  formats: string[];
  settings?: Record<string, unknown>;
}

export interface CachedArtifactMatch {
  documentId: string;
  documentName: string;
  entry: CacheEntry;
  artifact: CacheArtifact;
  artifactPath: string;
}

function settingsCompatible(
  settingsKey: string,
  settings: Record<string, unknown> | undefined,
): boolean {
  if (settings === undefined) return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(settingsKey) as unknown;
  } catch {
    return true;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return true;
  const record = parsed as Record<string, unknown>;
  for (const [key, value] of Object.entries(settings)) {
    if (key in record && record[key] !== value) return false;
  }
  return true;
}

/**
 * Finds the newest cache entry for a node/format pair whose artifact still
 * matches its recorded SHA-256. A missing or mismatched artifact is a miss,
 * never fresh data.
 */
export async function lookupCachedArtifact(
  cache: OfflineCache,
  lookup: ArtifactLookup,
  warn: (message: string) => void,
): Promise<CachedArtifactMatch | undefined> {
  const formats = new Set(lookup.formats.map((format) => format.toLowerCase()));
  for (const document of cache.documents) {
    const candidates = document.index.entries
      .filter((entry) => entry.nodeId === lookup.nodeId)
      .filter((entry) => formats.has(entry.format.toLowerCase()))
      .filter((entry) => settingsCompatible(entry.settingsKey, lookup.settings))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    for (const entry of candidates) {
      const artifact = document.index.artifacts[entry.artifactSha256];
      if (artifact === undefined) {
        warn(`Cache entry ${entry.id} refers to a missing artifact; ignored.`);
        continue;
      }
      const artifactPath = getDocumentArtifactPath(
        cache.home,
        document.documentId,
        artifact.sha256,
      );
      try {
        const stat = await fs.stat(artifactPath);
        if (!stat.isFile()) continue;
        if (stat.size !== artifact.size) {
          warn(`Cached artifact ${artifact.sha256.slice(0, 12)} has the wrong size; ignored.`);
          continue;
        }
        const digest = await sha256File(artifactPath);
        if (digest !== artifact.sha256) {
          warn(`Cached artifact ${artifact.sha256.slice(0, 12)} failed its checksum; ignored.`);
          continue;
        }
      } catch {
        continue;
      }
      return {
        documentId: document.documentId,
        documentName: document.documentName,
        entry,
        artifact,
        artifactPath,
      };
    }
  }
  return undefined;
}

export function fingerprintForNode(
  cache: OfflineCache,
  nodeId: string,
  format = "json",
): string | undefined {
  for (const document of cache.documents) {
    const match = document.index.entries
      .filter((entry) => entry.nodeId === nodeId && entry.format === format && entry.fingerprint)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
    if (match?.fingerprint !== undefined) return match.fingerprint;
  }
  return undefined;
}
