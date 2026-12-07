import fs from "node:fs/promises";
import path from "node:path";
import {
  NodeSupplementSchema,
  SPEC_FORMAT_VERSION,
  type ExportItemResult,
  type ManifestFile,
  type NodeSummary,
  type NodeSupplement,
} from "@figbridge/shared";
import {
  generateScreenSpec,
  readJsonFile,
  safeJoin,
  sha256File,
  sha256Hex,
  writeFileAtomic,
  writeJsonFileAtomic,
  ensureDirSecure,
} from "@figbridge/shared/node";
import type { CliContext } from "../context.js";
import { nowIso } from "../util/time.js";
import { artifactTarget } from "./assets.js";
import { recordFiles, type FileToRecord } from "./manifest.js";
import type { PlannedScreen } from "./plan.js";

export interface BundleArtifactInfo {
  artifactId: string;
  name: string;
  kind: string;
  mime: string;
  size: number;
  sha256: string;
  relPath: string;
}

export interface FinalizeInput {
  bundleDir: string;
  nodeId: string;
  pageId: string;
  pageName: string;
  fingerprint: string;
  source: "live" | "cache";
  formats: string[];
  document?: { localId: string; name: string };
  category?: string;
  theme?: string;
  device?: string;
  artifacts: BundleArtifactInfo[];
  summary?: NodeSummary;
}

export interface FinalizeResult {
  files: ManifestFile[];
  warnings: string[];
  components: string[];
  fingerprint: string;
  specPath?: string;
}

function unwrapDocument(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record.document !== null &&
    typeof record.document === "object" &&
    !Array.isArray(record.document)
  ) {
    return record.document as Record<string, unknown>;
  }
  if (record.nodes !== null && typeof record.nodes === "object" && !Array.isArray(record.nodes)) {
    for (const entry of Object.values(record.nodes as Record<string, unknown>)) {
      if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
        const document = (entry as Record<string, unknown>).document;
        if (document !== null && typeof document === "object" && !Array.isArray(document)) {
          return document as Record<string, unknown>;
        }
      }
    }
  }
  return record;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Bounded component reference extraction for DESIGN_INDEX.md. */
export function collectComponentRefs(
  design: unknown,
  supplement: NodeSupplement | undefined,
): string[] {
  const root = unwrapDocument(design);
  if (root === null) return [];
  const refs = new Map<string, string>();
  const components = root.components;
  if (isRecord(components)) {
    for (const entry of Object.values(components)) {
      if (!isRecord(entry)) continue;
      const id = typeof entry.id === "string" ? entry.id : undefined;
      const name = typeof entry.name === "string" ? entry.name : undefined;
      if (id !== undefined && name !== undefined) refs.set(id, name);
    }
  }
  const queue: unknown[] = Array.isArray(root.children) ? [...root.children] : [];
  let visited = 0;
  while (queue.length > 0 && visited < 5000) {
    const node = queue.shift();
    visited += 1;
    if (!isRecord(node)) continue;
    const type = typeof node.type === "string" ? node.type : "";
    const id = typeof node.id === "string" ? node.id : undefined;
    const name = typeof node.name === "string" ? node.name : undefined;
    if (
      (type === "COMPONENT" || type === "COMPONENT_SET") &&
      id !== undefined &&
      name !== undefined
    ) {
      refs.set(id, name);
    }
    const componentId = typeof node.componentId === "string" ? node.componentId : undefined;
    if (componentId !== undefined && !refs.has(componentId)) {
      refs.set(componentId, name ?? componentId);
    }
    if (Array.isArray(node.children)) queue.push(...node.children);
  }
  if (supplement?.mainComponent !== undefined) {
    refs.set(supplement.mainComponent.id, supplement.mainComponent.name);
  }
  return [...refs.entries()]
    .map(([id, name]) => `${name} (${id})`)
    .sort((left, right) => left.localeCompare(right));
}

async function readOptionalJson(
  bundleDir: string,
  relPath: string,
  warnings: string[],
): Promise<unknown | undefined> {
  const absolute = safeJoin(bundleDir, ...relPath.split("/"));
  try {
    const value = await readJsonFile<unknown>(absolute);
    return value ?? undefined;
  } catch {
    warnings.push(`Could not parse ${relPath}; it was left out of the generated spec.`);
    return undefined;
  }
}

/**
 * Writes spec.md, metadata.json and assets/index.json for an already downloaded
 * screen bundle, then hashes every file for the manifest.
 */
export async function finalizeScreenBundle(input: FinalizeInput): Promise<FinalizeResult> {
  const warnings: string[] = [];
  const designArtifact =
    input.artifacts.find((artifact) => artifact.kind === "design") ??
    input.artifacts.find((artifact) => artifact.relPath === "design.json");
  const supplementArtifact =
    input.artifacts.find((artifact) => artifact.kind === "supplement") ??
    input.artifacts.find((artifact) => artifact.relPath === "supplement.json");

  const design =
    designArtifact === undefined
      ? undefined
      : await readOptionalJson(input.bundleDir, designArtifact.relPath, warnings);
  const supplementRaw =
    supplementArtifact === undefined
      ? undefined
      : await readOptionalJson(input.bundleDir, supplementArtifact.relPath, warnings);
  let supplement: NodeSupplement | undefined;
  if (supplementRaw !== undefined) {
    const parsed = NodeSupplementSchema.safeParse(supplementRaw);
    if (parsed.success) supplement = supplementRaw as NodeSupplement;
    else warnings.push("supplement.json did not match the v1 supplement schema; it was not used.");
  }

  if (design === undefined) {
    warnings.push("design.json is missing; spec.md was not generated for this screen.");
  }

  const components = collectComponentRefs(design, supplement);
  const assetArtifacts = input.artifacts.filter((artifact) =>
    artifact.relPath.startsWith("assets/"),
  );

  const assetIndexTarget = path.join(input.bundleDir, "assets", "index.json");
  await ensureDirSecure(path.join(input.bundleDir, "assets"), 0o755);
  await writeJsonFileAtomic(
    assetIndexTarget,
    {
      nodeId: input.nodeId,
      assets: assetArtifacts.map((artifact) => ({
        artifactId: artifact.artifactId,
        name: artifact.name,
        path: artifact.relPath,
        kind: artifact.kind,
        mime: artifact.mime,
        size: artifact.size,
        sha256: artifact.sha256,
      })),
    },
    0o644,
  );

  let specPath: string | undefined;
  if (design !== undefined) {
    try {
      const spec = generateScreenSpec({
        design,
        ...(supplement === undefined ? {} : { supplement }),
        ...(input.summary === undefined ? {} : { summary: input.summary }),
        metadata: {
          nodeId: input.nodeId,
          pageId: input.pageId,
          pageName: input.pageName,
          ...(input.category === undefined ? {} : { category: input.category }),
          ...(input.theme === undefined ? {} : { theme: input.theme }),
          ...(input.device === undefined ? {} : { device: input.device }),
          ...(input.fingerprint.length > 0 ? { fingerprint: input.fingerprint } : {}),
          source:
            input.source === "cache"
              ? "FigBridge cache (previously exported through the Figma Plugin API)"
              : "Figma Plugin API (JSON_REST_V1 + supplement)",
        },
        assets: input.artifacts
          .filter((artifact) => artifact.relPath.startsWith("assets/"))
          .map((artifact) => ({
            name: artifact.name,
            path: artifact.relPath,
            kind: artifact.kind,
            mime: artifact.mime,
          })),
      });
      specPath = path.join(input.bundleDir, "spec.md");
      await writeFileAtomic(specPath, spec, 0o644);
    } catch (error) {
      warnings.push(
        `spec.md could not be generated: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const metadata = {
    schemaVersion: 1,
    specFormatVersion: SPEC_FORMAT_VERSION,
    nodeId: input.nodeId,
    pageId: input.pageId,
    pageName: input.pageName,
    fingerprint: input.fingerprint,
    source: input.source,
    exportedAt: nowIso(),
    ...(input.document === undefined ? {} : { document: input.document }),
    ...(input.category === undefined ? {} : { category: input.category }),
    ...(input.theme === undefined ? {} : { theme: input.theme }),
    ...(input.device === undefined ? {} : { device: input.device }),
    formats: input.formats,
    artifacts: input.artifacts.map((artifact) => ({
      artifactId: artifact.artifactId,
      name: artifact.name,
      path: artifact.relPath,
      kind: artifact.kind,
      mime: artifact.mime,
      size: artifact.size,
      sha256: artifact.sha256,
    })),
    components,
    warnings,
  };
  await writeJsonFileAtomic(path.join(input.bundleDir, "metadata.json"), metadata, 0o644);

  const filesToRecord: FileToRecord[] = input.artifacts.map((artifact) => ({
    absolute: safeJoin(input.bundleDir, ...artifact.relPath.split("/")),
    kind: artifact.kind,
    ...(artifact.mime.length === 0 ? {} : { mime: artifact.mime }),
  }));
  filesToRecord.push({
    absolute: path.join(input.bundleDir, "metadata.json"),
    kind: "metadata",
    mime: "application/json",
  });
  filesToRecord.push({ absolute: assetIndexTarget, kind: "index", mime: "application/json" });
  if (specPath !== undefined) {
    filesToRecord.push({ absolute: specPath, kind: "spec", mime: "text/markdown" });
  }
  const files = await recordFiles(input.bundleDir, filesToRecord);

  return {
    files,
    warnings,
    components,
    fingerprint: input.fingerprint,
    ...(specPath === undefined ? {} : { specPath }),
  };
}

export interface MaterializeInput {
  ctx: CliContext;
  exportId: string;
  item: ExportItemResult;
  bundleDir: string;
  source: "live" | "cache";
  document?: { localId: string; name: string };
  planItem?: PlannedScreen;
  formats?: string[];
  category?: string;
  theme?: string;
  device?: string;
}

/** Downloads one export item's artifacts and finalizes its screen bundle. */
export async function materializeScreenBundle(input: MaterializeInput): Promise<FinalizeResult> {
  const { item } = input;
  await ensureDirSecure(input.bundleDir, 0o755);
  const usedNames = new Set<string>();
  const usedSha = new Map<string, { relPath: string; duplicate: boolean }>();
  const downloaded: BundleArtifactInfo[] = [];
  const api = await input.ctx.api();

  for (const artifact of item.artifacts) {
    const target = artifactTarget(artifact, usedNames, usedSha);
    if (target.duplicate) continue;
    const absolute = safeJoin(input.bundleDir, ...target.relPath.split("/"));
    input.ctx.out.progress(
      `Downloading ${target.relPath} (${artifact.name}, ${artifact.size} bytes)…`,
    );
    const result = await api.downloadExportArtifact(
      input.exportId,
      artifact.id,
      absolute,
      artifact.sha256,
    );
    downloaded.push({
      artifactId: artifact.id,
      name: artifact.name,
      kind: artifact.kind,
      mime: artifact.mime,
      size: result.size,
      sha256: result.sha256,
      relPath: target.relPath,
    });
  }

  const designArtifact = downloaded.find((artifact) => artifact.kind === "design");
  let fingerprint = item.fingerprint ?? "";
  if (fingerprint.length === 0 && designArtifact !== undefined) {
    try {
      fingerprint = await sha256File(
        safeJoin(input.bundleDir, ...designArtifact.relPath.split("/")),
      );
    } catch {
      fingerprint = await sha256Hex(`${item.nodeId}:${item.id}`);
    }
  }
  if (fingerprint.length === 0) {
    fingerprint = await sha256Hex(`${item.nodeId}:${item.id}`);
  }

  return finalizeScreenBundle({
    bundleDir: input.bundleDir,
    nodeId: item.nodeId,
    pageId: item.pageId ?? input.planItem?.pageId ?? item.summary?.pageId ?? "",
    pageName: item.pageName ?? input.planItem?.pageName ?? item.summary?.pageName ?? "",
    fingerprint,
    source: input.source,
    formats:
      input.formats ?? input.planItem?.formats ?? downloaded.map((artifact) => artifact.kind),
    ...(input.document === undefined ? {} : { document: input.document }),
    ...(input.planItem?.category === undefined
      ? input.category === undefined
        ? {}
        : { category: input.category }
      : { category: input.planItem.category }),
    ...(input.theme === undefined ? {} : { theme: input.theme }),
    ...(input.device === undefined ? {} : { device: input.device }),
    ...(item.summary === undefined ? {} : { summary: item.summary }),
    artifacts: downloaded,
  });
}

export async function directoryFiles(dir: string): Promise<string[]> {
  const output: string[] = [];
  const visit = async (current: string): Promise<void> => {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const child = path.join(current, entry.name);
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile()) output.push(child);
    }
  };
  await visit(dir);
  return output;
}
