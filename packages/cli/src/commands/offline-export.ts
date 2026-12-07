import { BridgeError } from "@figbridge/shared";
import { copyFileAtomic, sha256File } from "@figbridge/shared/node";
import type { CliContext } from "../context.js";
import {
  fingerprintForNode,
  lookupCachedArtifact,
  type CachedArtifactMatch,
  type OfflineCache,
} from "../offline/cache-reader.js";
import { loadOfflineCache } from "../offline/cache-reader.js";

export async function loadOfflineCacheFor(ctx: CliContext): Promise<OfflineCache> {
  const cache = await loadOfflineCache(ctx.home);
  for (const warning of cache.warnings) ctx.out.warn(warning);
  return cache;
}

export async function requireOfflineArtifact(
  ctx: CliContext,
  cache: OfflineCache,
  input: {
    nodeId: string;
    format: string;
    formats: string[];
    settings?: Record<string, unknown>;
  },
): Promise<CachedArtifactMatch> {
  const match = await lookupCachedArtifact(
    cache,
    {
      nodeId: input.nodeId,
      formats: input.formats,
      ...(input.settings === undefined ? {} : { settings: input.settings }),
    },
    (message) => ctx.out.warn(message),
  );
  if (match === undefined) {
    throw new BridgeError(
      "CACHE_MISS",
      `No cached ${input.format.toUpperCase()} artifact exists for node ${input.nodeId} with these settings.`,
      {
        details: {
          nodeId: input.nodeId,
          format: input.format,
          suggestions: [
            `Export the node online first: figbridge export ${input.nodeId} --format ${input.format}`,
            "Then retry with --offline",
          ],
        },
      },
    );
  }
  return match;
}

export function requireOfflineFingerprint(cache: OfflineCache, nodeId: string): string {
  const fingerprint = fingerprintForNode(cache, nodeId, "json");
  if (fingerprint === undefined) {
    throw new BridgeError(
      "CACHE_MISS",
      `The cache has no design fingerprint for node ${nodeId}; a raster-only cache entry cannot be treated as current.`,
      {
        details: {
          nodeId,
          suggestions: [
            `Export the design JSON online first: figbridge export ${nodeId} --format json`,
          ],
        },
      },
    );
  }
  return fingerprint;
}

export async function copyCachedArtifact(
  match: CachedArtifactMatch,
  target: string,
): Promise<{ size: number; sha256: string }> {
  await copyFileAtomic(match.artifactPath, target, 0o644);
  const digest = await sha256File(target);
  if (digest !== match.artifact.sha256) {
    throw new BridgeError("CACHE_CORRUPT", "The copied cache artifact failed its checksum.", {
      details: { expected: match.artifact.sha256, actual: digest },
    });
  }
  return { size: match.artifact.size, sha256: digest };
}

/** Collects cached image/vector assets for a node, deduplicated by SHA-256. */
export async function collectOfflineAssets(
  cache: OfflineCache,
  nodeId: string,
): Promise<CachedArtifactMatch[]> {
  const seen = new Set<string>();
  const matches: CachedArtifactMatch[] = [];
  for (const document of cache.documents) {
    const entries = document.index.entries
      .filter((entry) => entry.nodeId === nodeId)
      .filter((entry) => ["assets", "asset", "image", "icon"].includes(entry.format.toLowerCase()))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    for (const entry of entries) {
      const artifact = document.index.artifacts[entry.artifactSha256];
      if (artifact === undefined || seen.has(artifact.sha256)) continue;
      const artifactPath = document.paths.artifacts + "/" + artifact.sha256;
      try {
        const digest = await sha256File(artifactPath);
        if (digest !== artifact.sha256) continue;
      } catch {
        continue;
      }
      seen.add(artifact.sha256);
      matches.push({
        documentId: document.documentId,
        documentName: document.documentName,
        entry,
        artifact,
        artifactPath,
      });
    }
  }
  return matches;
}
