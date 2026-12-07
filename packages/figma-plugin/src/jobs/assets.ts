import { BridgeError, MAX_PLUGIN_ARTIFACTS_PER_JOB } from "@figbridge/shared";
import type { AssetSkipInfo, AssetsPayload, Job } from "@figbridge/shared";
import {
  DEFAULT_ASSET_BYTES,
  DEFAULT_ICON_ASSET_LIMIT,
  DEFAULT_IMAGE_ASSET_LIMIT,
  MAX_ICON_ASSET_BYTES,
} from "../constants";
import { collectSceneSubtree } from "../extract/subtree";
import { assertNotCancelled, type JobArtifacts, type JobContext, type JobOutcome } from "./types";
import { loadForRead, resolveNode } from "./nodes";
import { safeArtifactName, sniffImageMime } from "../util/names";
import { sha256Hex } from "../util/sha256";
import { utf8Encode } from "../util/utf8";

const ICON_NODE_TYPES = new Set([
  "VECTOR",
  "BOOLEAN_OPERATION",
  "ELLIPSE",
  "STAR",
  "POLYGON",
  "LINE",
  "RECTANGLE",
  "GROUP",
  "FRAME",
  "COMPONENT",
]);

const ICON_MAX_DIMENSION = 256;

interface ImageCandidate {
  hash: string;
  node: SceneNode;
}

function paintsOf(node: SceneNode | PageNode): Paint[] {
  const paints: Paint[] = [];
  const record = node as unknown as Record<string, unknown>;
  for (const field of ["fills", "strokes", "backgrounds"]) {
    const value = record[field];
    if (Array.isArray(value)) paints.push(...(value as Paint[]));
  }
  return paints;
}

function imageHashesOf(node: SceneNode | PageNode): string[] {
  const hashes: string[] = [];
  for (const paint of paintsOf(node)) {
    if (paint.type === "IMAGE" && paint.imageHash !== null) hashes.push(paint.imageHash);
  }
  return hashes;
}

function subtreeHasTextOrImage(node: SceneNode): boolean {
  if (node.type === "TEXT") return true;
  if (imageHashesOf(node).length > 0) return true;
  if (!("children" in node)) return false;
  for (const child of node.children) {
    if (subtreeHasTextOrImage(child)) return true;
  }
  return false;
}

function hasSelectedAncestor(node: SceneNode, selected: Set<string>): boolean {
  let current: BaseNode | null = node.parent;
  let depth = 0;
  while (current !== null && depth < 128) {
    if (selected.has(current.id)) return true;
    if (current.type === "PAGE" || current.type === "DOCUMENT") return false;
    current = current.parent;
    depth += 1;
  }
  return false;
}

function isIconCandidate(node: SceneNode): boolean {
  if (!ICON_NODE_TYPES.has(node.type)) return false;
  if (node.name.trim().length === 0) return false;
  if (node.width < 1 || node.height < 1) return false;
  if (node.width > ICON_MAX_DIMENSION || node.height > ICON_MAX_DIMENSION) return false;
  return !subtreeHasTextOrImage(node);
}

export async function runNodeAssets(
  job: Extract<Job, { type: "node.assets" }>,
  context: JobContext,
  artifacts: JobArtifacts,
): Promise<JobOutcome> {
  const node = await resolveNode(context.env, job.nodeId);
  if (node.type === "DOCUMENT") {
    throw new BridgeError("UNSUPPORTED_NODE", "The document root has no assets.", {
      details: { nodeId: job.nodeId },
    });
  }
  await loadForRead(node);

  const strategy = job.strategy;
  const defaultLimit = strategy === "icons" ? DEFAULT_ICON_ASSET_LIMIT : DEFAULT_IMAGE_ASSET_LIMIT;
  const maxAssets = Math.min(MAX_PLUGIN_ARTIFACTS_PER_JOB, job.maxAssets ?? defaultLimit);
  const maxBytes = job.maxBytes ?? DEFAULT_ASSET_BYTES;

  const { nodes, truncated } = collectSceneSubtree(node);
  const skipped: AssetSkipInfo[] = [];
  let usedBytes = 0;

  const canUpload = (size: number): boolean => {
    if (artifacts.count >= MAX_PLUGIN_ARTIFACTS_PER_JOB) return false;
    return usedBytes + size <= maxBytes;
  };

  const skip = (entry: AssetSkipInfo): void => {
    skipped.push(entry);
  };

  if (truncated) {
    skip({ name: node.name, reason: "subtree-scan-limit-reached" });
  }

  let imageIndex = 0;
  let iconIndex = 0;

  if (strategy === "images" || strategy === "all") {
    const seenHashes = new Set<string>();
    const candidates: ImageCandidate[] = [];
    for (const candidate of nodes) {
      for (const hash of imageHashesOf(candidate)) {
        if (seenHashes.has(hash)) continue;
        seenHashes.add(hash);
        candidates.push({ hash, node: candidate });
      }
    }

    for (const candidate of candidates) {
      assertNotCancelled(context);
      if (artifacts.count >= maxAssets) {
        skip({
          nodeId: candidate.node.id,
          name: candidate.node.name,
          reason: "asset-limit-reached",
        });
        continue;
      }
      const image = context.env.getImageByHash(candidate.hash);
      if (image === null) {
        skip({ nodeId: candidate.node.id, name: candidate.node.name, reason: "image-unavailable" });
        continue;
      }

      let bytes: Uint8Array;
      try {
        bytes = await image.getBytesAsync();
      } catch {
        skip({ nodeId: candidate.node.id, name: candidate.node.name, reason: "image-read-failed" });
        continue;
      }

      if (!canUpload(bytes.byteLength)) {
        skip({
          nodeId: candidate.node.id,
          name: candidate.node.name,
          reason: "asset-bytes-cap-reached",
        });
        continue;
      }

      const { mime, extension } = sniffImageMime(bytes);
      const name = safeArtifactName(
        `${candidate.node.name}-${candidate.hash.slice(0, 8)}.${extension}`,
        `image-${candidate.hash.slice(0, 8)}.${extension}`,
      );
      await artifacts.add({
        id: `image-${imageIndex}`,
        name,
        kind: "image",
        mime,
        bytes,
      });
      imageIndex += 1;
      usedBytes += bytes.byteLength;
    }
  }

  if (strategy === "icons" || strategy === "all") {
    const selected = new Set<string>();
    const seenIconHashes = new Set<string>();

    for (const candidate of nodes) {
      assertNotCancelled(context);
      if (artifacts.count >= maxAssets) {
        skip({ nodeId: candidate.id, name: candidate.name, reason: "asset-limit-reached" });
        continue;
      }
      if (!isIconCandidate(candidate)) continue;
      if (hasSelectedAncestor(candidate, selected)) continue;

      let svg: string;
      try {
        svg = await candidate.exportAsync({ format: "SVG_STRING", svgOutlineText: true });
      } catch {
        skip({ nodeId: candidate.id, name: candidate.name, reason: "export-failed" });
        continue;
      }

      const bytes = utf8Encode(svg);
      if (bytes.byteLength > MAX_ICON_ASSET_BYTES) {
        skip({ nodeId: candidate.id, name: candidate.name, reason: "artifact-too-large" });
        continue;
      }
      if (!canUpload(bytes.byteLength)) {
        skip({ nodeId: candidate.id, name: candidate.name, reason: "asset-bytes-cap-reached" });
        continue;
      }

      const digest = sha256Hex(bytes);
      if (seenIconHashes.has(digest)) {
        skip({ nodeId: candidate.id, name: candidate.name, reason: "duplicate" });
        selected.add(candidate.id);
        continue;
      }

      await artifacts.add({
        id: `icon-${iconIndex}`,
        name: safeArtifactName(`${candidate.name}.svg`, `icon-${digest.slice(0, 8)}.svg`),
        kind: "asset",
        mime: "image/svg+xml",
        bytes,
      });
      iconIndex += 1;
      selected.add(candidate.id);
      seenIconHashes.add(digest);
      usedBytes += bytes.byteLength;
    }
  }

  const payload: AssetsPayload = { assets: artifacts.list(), skipped };
  return { payload, artifacts: artifacts.list() };
}
