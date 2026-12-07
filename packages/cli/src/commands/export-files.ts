import type { ExportArtifactInfo, ManifestFile } from "@figbridge/shared";
import { safeJoin } from "@figbridge/shared/node";
import type { CliContext } from "../context.js";
import { artifactTarget } from "../exports/assets.js";
import { recordFiles } from "../exports/manifest.js";

export interface WrittenArtifact {
  path: string;
  kind: string;
  mime: string;
  size: number;
  sha256: string;
  artifactId: string;
}

/** Downloads every artifact from one completed item into a directory. */
export async function downloadItemArtifacts(
  ctx: CliContext,
  exportId: string,
  artifacts: readonly ExportArtifactInfo[],
  dir: string,
): Promise<{ files: ManifestFile[]; written: WrittenArtifact[] }> {
  const api = await ctx.api();
  const usedNames = new Set<string>();
  const usedSha = new Map<string, { relPath: string; duplicate: boolean }>();
  const written: WrittenArtifact[] = [];
  for (const artifact of artifacts) {
    const target = artifactTarget(artifact, usedNames, usedSha);
    if (target.duplicate) continue;
    const absolute = safeJoin(dir, ...target.relPath.split("/"));
    ctx.out.progress(`Downloading ${target.relPath}…`);
    const result = await api.downloadExportArtifact(
      exportId,
      artifact.id,
      absolute,
      artifact.sha256,
    );
    written.push({
      path: target.relPath,
      kind: artifact.kind,
      mime: artifact.mime,
      size: result.size,
      sha256: result.sha256,
      artifactId: artifact.id,
    });
  }
  const files = await recordFiles(
    dir,
    written.map((entry) => ({
      absolute: safeJoin(dir, ...entry.path.split("/")),
      kind: entry.kind,
      mime: entry.mime,
    })),
  );
  return { files, written };
}
