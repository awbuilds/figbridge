import path from "node:path";
import { writeJsonFileAtomic } from "@figbridge/shared/node";
import { sanitizeFilename } from "@figbridge/shared/node";
import type { ExportArtifactInfo } from "@figbridge/shared";

const FIXED_NAMES: Record<string, string> = {
  design: "design.json",
  supplement: "supplement.json",
  png: "preview.png",
  svg: "screen.svg",
  jpg: "screen.jpg",
  pdf: "screen.pdf",
};

export interface ArtifactTarget {
  relPath: string;
  /** True when an earlier artifact with the same SHA-256 was already written. */
  duplicate: boolean;
}

function withSuffix(name: string, suffix: string): string {
  const extension = path.extname(name);
  const stem = extension.length > 0 ? name.slice(0, -extension.length) : name;
  return `${stem}-${suffix}${extension}`;
}

function assetFileName(artifact: ExportArtifactInfo, used: Set<string>): string {
  const fallback = `${artifact.kind}-${artifact.sha256.slice(0, 8)}`;
  let name = sanitizeFilename(artifact.name, { fallback, maxLength: 80 });
  if (path.extname(name).length === 0) {
    const extension = mimeExtension(artifact.mime);
    if (extension !== undefined) name = `${name}${extension}`;
  }
  if (used.has(name)) name = withSuffix(name, artifact.sha256.slice(0, 8));
  let counter = 2;
  while (used.has(name)) {
    name = withSuffix(name, String(counter));
    counter += 1;
  }
  return name;
}

function mimeExtension(mime: string): string | undefined {
  const map: Record<string, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/svg+xml": ".svg",
    "application/pdf": ".pdf",
    "application/json": ".json",
    "image/webp": ".webp",
    "image/gif": ".gif",
  };
  return map[mime];
}

/**
 * Maps an artifact to its conventional path inside a screen bundle. Assets are
 * deduplicated within the screen by SHA-256 so identical images are stored once.
 */
export function artifactTarget(
  artifact: ExportArtifactInfo,
  usedNames: Set<string>,
  usedSha: Map<string, ArtifactTarget>,
): ArtifactTarget {
  const previous = usedSha.get(artifact.sha256);
  if (previous !== undefined) return { relPath: previous.relPath, duplicate: true };

  const fixed = FIXED_NAMES[artifact.kind];
  let relPath: string;
  if (fixed !== undefined) {
    relPath = fixed;
    if (usedNames.has(relPath)) {
      relPath = withSuffix(fixed, artifact.sha256.slice(0, 8));
    }
  } else {
    relPath = path.posix.join("assets", assetFileName(artifact, usedNames));
  }
  usedNames.add(relPath);
  const target: ArtifactTarget = { relPath, duplicate: false };
  usedSha.set(artifact.sha256, target);
  return target;
}

export interface AssetIndexEntry {
  artifactId: string;
  name: string;
  path: string;
  kind: string;
  mime: string;
  size: number;
  sha256: string;
}

export interface AssetIndexFile {
  nodeId: string;
  assets: AssetIndexEntry[];
}

export async function writeAssetsIndex(bundleDir: string, index: AssetIndexFile): Promise<string> {
  const target = path.join(bundleDir, "assets", "index.json");
  await writeJsonFileAtomic(target, index, 0o644);
  return target;
}
