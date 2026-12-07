import {
  ARTIFACT_KINDS,
  EXPORT_ITEM_STATUSES,
  EXPORT_STATUSES,
  SESSION_STATES,
  type CacheStatus,
  type ComponentInfo,
  type ComponentsPayload,
  type DocumentInventory,
  type ExportArtifactInfo,
  type ExportItemResult,
  type ExportSession,
  type FigmaDocumentInfo,
  type NodeChildrenPayload,
  type NodeSummary,
  type NodeSupplement,
  type PageRef,
  type PageScreensPayload,
  type PrototypeInfo,
  type PrototypePayload,
  type SessionInfo,
  type SelectionPayload,
  type ServerStatus,
  type StyleInfo,
  type StylesPayload,
  type VariableCollectionInfo,
  type VariableInfo,
  type VariablesPayload,
} from "@figbridge/shared";
import { BridgeError } from "@figbridge/shared";

export type UnknownRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function record(value: unknown, label: string): UnknownRecord {
  if (!isRecord(value)) {
    throw new BridgeError("INTERNAL", `Unexpected ${label} response from the server.`);
  }
  return value;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new BridgeError("INTERNAL", `Server response is missing ${label}.`);
  }
  return value;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function arrayOf(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new BridgeError("INTERNAL", `Server response is missing ${label}.`);
  }
  return value;
}

function unwrap(value: unknown, key: string): unknown {
  if (isRecord(value) && key in value) return value[key];
  return value;
}

export interface HealthInfo {
  name?: string;
  version: string;
  protocolVersion?: number;
  status?: string;
  uptimeSeconds?: number;
}

export function normalizeHealth(value: unknown): HealthInfo {
  const root = record(value, "health");
  const inner = isRecord(root.data) ? root.data : root;
  const version = optionalText(inner.version) ?? optionalText(root.version);
  return {
    ...(optionalText(inner.name) === undefined ? {} : { name: optionalText(inner.name) }),
    version: version ?? "unknown",
    ...(optionalNumber(inner.protocolVersion) === undefined
      ? {}
      : { protocolVersion: optionalNumber(inner.protocolVersion) }),
    ...(optionalText(inner.status) === undefined ? {} : { status: optionalText(inner.status) }),
    ...(optionalNumber(inner.uptimeSeconds) === undefined
      ? {}
      : { uptimeSeconds: optionalNumber(inner.uptimeSeconds) }),
  };
}

export interface PairingCodeInfo {
  code: string;
  expiresAt: string;
}

export function normalizePairingCode(value: unknown): PairingCodeInfo {
  const root = record(value, "pairing code");
  const code = optionalText(root.code);
  const expiresAt = optionalText(root.expiresAt);
  if (code === undefined || expiresAt === undefined) {
    throw new BridgeError("INTERNAL", "The server did not return a pairing code and expiry.");
  }
  return { code, expiresAt };
}

export function normalizeDocument(value: unknown): FigmaDocumentInfo {
  const root = record(unwrap(value, "document"), "document");
  return {
    ...(root as unknown as FigmaDocumentInfo),
    localId: text(root.localId, "document.localId"),
    name: text(root.name, "document.name"),
    pageCount: optionalNumber(root.pageCount) ?? 0,
    pages: normalizePages(root.pages),
    currentPageId: text(root.currentPageId, "document.currentPageId"),
    currentPageName: text(root.currentPageName, "document.currentPageName"),
    editorType: optionalText(root.editorType) ?? "figma",
    selection: Array.isArray(root.selection)
      ? (root.selection as FigmaDocumentInfo["selection"])
      : [],
    pluginVersion: optionalText(root.pluginVersion) ?? "unknown",
  };
}

export function normalizePages(value: unknown): PageRef[] {
  const list = Array.isArray(value) ? value : arrayOf(unwrap(value, "pages"), "pages");
  return list.filter(isRecord).map((page, index) => ({
    id: text(page.id, "page.id"),
    name: text(page.name, "page.name"),
    index: optionalNumber(page.index) ?? index,
    isCurrent: optionalBoolean(page.isCurrent),
  }));
}

export function normalizePageScreens(value: unknown): PageScreensPayload {
  const root = record(value, "page screens");
  const page = record(root.page, "page screens.page");
  return {
    page: {
      id: text(page.id, "page.id"),
      name: text(page.name, "page.name"),
      index: optionalNumber(page.index) ?? 0,
      isCurrent: optionalBoolean(page.isCurrent),
    },
    screens: Array.isArray(root.screens) ? (root.screens as PageScreensPayload["screens"]) : [],
    sections: Array.isArray(root.sections) ? (root.sections as PageScreensPayload["sections"]) : [],
    components: Array.isArray(root.components)
      ? (root.components as PageScreensPayload["components"])
      : [],
    ...(isRecord(root.prototype) ? { prototype: root.prototype as unknown as PrototypeInfo } : {}),
  };
}

export interface DeviceInfo {
  id: string;
  name: string;
  createdAt?: string;
  lastSeenAt?: string;
  pluginVersion?: string;
}

export function normalizeDevices(value: unknown): DeviceInfo[] {
  const list = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.devices)
      ? value.devices
      : [];
  return list.filter(isRecord).map((device) => ({
    id: text(device.id, "device.id"),
    name: optionalText(device.name) ?? "Unnamed device",
    ...(optionalText(device.createdAt) === undefined
      ? {}
      : { createdAt: optionalText(device.createdAt) }),
    ...(optionalText(device.lastSeenAt) === undefined
      ? {}
      : { lastSeenAt: optionalText(device.lastSeenAt) }),
    ...(optionalText(device.pluginVersion) === undefined
      ? {}
      : { pluginVersion: optionalText(device.pluginVersion) }),
  }));
}

export function normalizeSessions(value: unknown): SessionInfo[] {
  const list = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.sessions)
      ? value.sessions
      : [];
  return list.filter(isRecord).map(
    (session) =>
      ({
        id: text(session.id, "session.id"),
        ...(optionalText(session.deviceId) === undefined
          ? {}
          : { deviceId: optionalText(session.deviceId) }),
        documentId: optionalText(session.documentId) ?? "unknown",
        documentName: optionalText(session.documentName) ?? "Unknown document",
        pageCount: optionalNumber(session.pageCount) ?? 0,
        currentPageName: optionalText(session.currentPageName) ?? "",
        state: (SESSION_STATES as readonly string[]).includes(String(session.state))
          ? (session.state as SessionInfo["state"])
          : "offline",
        connectedAt: optionalText(session.connectedAt) ?? "",
        lastSeenAt: optionalText(session.lastSeenAt) ?? "",
        pluginVersion: optionalText(session.pluginVersion) ?? "unknown",
        ...(optionalText(session.clientName) === undefined
          ? {}
          : { clientName: optionalText(session.clientName) }),
      }) as SessionInfo,
  );
}

export function normalizeSelection(value: unknown): SelectionPayload {
  const root = record(value, "selection");
  return {
    pageId: optionalText(root.pageId) ?? "",
    pageName: optionalText(root.pageName) ?? "",
    nodes: Array.isArray(root.nodes) ? (root.nodes as NodeSummary[]) : [],
  };
}

export function normalizeNode(value: unknown): NodeSummary {
  const root = record(unwrap(value, "node"), "node");
  return {
    ...(root as unknown as NodeSummary),
    id: text(root.id, "node.id"),
    name: optionalText(root.name) ?? "",
    type: optionalText(root.type) ?? "UNKNOWN",
  };
}

export function normalizeNodeChildren(value: unknown): NodeChildrenPayload {
  const root = record(value, "node children");
  return {
    nodes: Array.isArray(root.nodes) ? (root.nodes as NodeSummary[]) : [],
    depth: optionalNumber(root.depth) ?? 1,
  };
}

export function normalizeVariables(value: unknown): VariablesPayload {
  const root = record(value, "variables");
  return {
    collections: Array.isArray(root.collections)
      ? (root.collections as VariableCollectionInfo[])
      : [],
    variables: Array.isArray(root.variables) ? (root.variables as VariableInfo[]) : [],
    ...(Array.isArray(root.unsupported) ? { unsupported: root.unsupported as string[] } : {}),
  };
}

export function normalizeStyles(value: unknown): StylesPayload {
  const root = record(value, "styles");
  return {
    styles: Array.isArray(root.styles) ? (root.styles as StyleInfo[]) : [],
    ...(Array.isArray(root.unsupported) ? { unsupported: root.unsupported as string[] } : {}),
  };
}

export function normalizeComponents(value: unknown): ComponentsPayload {
  const root = record(value, "components");
  return {
    components: Array.isArray(root.components) ? (root.components as ComponentInfo[]) : [],
    ...(Array.isArray(root.unsupported) ? { unsupported: root.unsupported as string[] } : {}),
  };
}

export function normalizePrototype(value: unknown): PrototypePayload {
  const root = record(value, "prototype");
  const prototype = isRecord(root.prototype) ? root.prototype : root;
  return {
    prototype: {
      flows: Array.isArray(prototype.flows) ? (prototype.flows as PrototypeInfo["flows"]) : [],
      reactions: Array.isArray(prototype.reactions)
        ? (prototype.reactions as PrototypeInfo["reactions"])
        : [],
      ...(Array.isArray(prototype.unsupported)
        ? { unsupported: prototype.unsupported as string[] }
        : {}),
    },
    ...(Array.isArray(root.unsupported) ? { unsupported: root.unsupported as string[] } : {}),
  };
}

export function normalizeInventory(value: unknown): DocumentInventory {
  const root = record(unwrap(value, "inventory"), "inventory");
  return {
    documentId: text(root.documentId, "inventory.documentId"),
    documentName: optionalText(root.documentName) ?? "Unknown document",
    pageCount: optionalNumber(root.pageCount) ?? 0,
    pages: arrayOf(root.pages, "inventory.pages")
      .filter(isRecord)
      .map((page) => ({
        pageId: text(page.pageId, "inventory page id"),
        pageName: optionalText(page.pageName) ?? "",
        index: optionalNumber(page.index) ?? 0,
        screens: Array.isArray(page.screens)
          ? (page.screens as DocumentInventory["pages"][number]["screens"])
          : [],
        sections: Array.isArray(page.sections)
          ? (page.sections as DocumentInventory["pages"][number]["sections"])
          : [],
        componentCount: optionalNumber(page.componentCount) ?? 0,
        scannedAt: optionalText(page.scannedAt) ?? "",
        source: page.source === "live" ? "live" : "cache",
      })),
    scannedAt: optionalText(root.scannedAt) ?? "",
    source: root.source === "live" ? "live" : "cache",
  };
}

function normalizeArtifact(value: unknown): ExportArtifactInfo {
  const artifact = record(value, "export artifact");
  const kind = String(artifact.kind ?? "");
  const sha = text(artifact.sha256, "artifact.sha256");
  if (!/^[a-f0-9]{64}$/.test(sha)) {
    throw new BridgeError("INTERNAL", "The export artifact is missing a valid SHA-256 digest.");
  }
  return {
    id: text(artifact.id, "artifact.id"),
    name: text(artifact.name, "artifact.name"),
    kind: (ARTIFACT_KINDS as readonly string[]).includes(kind)
      ? (kind as ExportArtifactInfo["kind"])
      : "other",
    mime: optionalText(artifact.mime) ?? "application/octet-stream",
    size: optionalNumber(artifact.size) ?? 0,
    sha256: sha,
    ...(optionalText(artifact.format) === undefined
      ? {}
      : { format: optionalText(artifact.format) }),
  };
}

function normalizeExportItem(value: unknown): ExportItemResult {
  const item = record(value, "export item");
  const status = String(item.status ?? "");
  return {
    id: text(item.id, "export item id"),
    nodeId: text(item.nodeId, "export item nodeId"),
    ...(optionalText(item.name) === undefined ? {} : { name: optionalText(item.name) }),
    ...(optionalText(item.pageId) === undefined ? {} : { pageId: optionalText(item.pageId) }),
    ...(optionalText(item.pageName) === undefined ? {} : { pageName: optionalText(item.pageName) }),
    status: (EXPORT_ITEM_STATUSES as readonly string[]).includes(status)
      ? (status as ExportItemResult["status"])
      : "failed",
    ...(optionalText(item.fingerprint) === undefined
      ? {}
      : { fingerprint: optionalText(item.fingerprint) }),
    artifacts: Array.isArray(item.artifacts) ? item.artifacts.map(normalizeArtifact) : [],
    ...(Array.isArray(item.reused)
      ? { reused: item.reused.filter((entry): entry is string => typeof entry === "string") }
      : {}),
    ...(isRecord(item.error) ? { error: item.error as unknown as ExportItemResult["error"] } : {}),
    ...(isRecord(item.summary) ? { summary: item.summary as unknown as NodeSummary } : {}),
    ...(optionalText(item.startedAt) === undefined
      ? {}
      : { startedAt: optionalText(item.startedAt) }),
    ...(optionalText(item.finishedAt) === undefined
      ? {}
      : { finishedAt: optionalText(item.finishedAt) }),
  };
}

export function normalizeExportSession(value: unknown): ExportSession {
  const root = record(unwrap(value, "export session"), "export session");
  const id = text(root.id, "export.id");
  if (!/^exp_[a-z0-9]{8,64}$/.test(id)) {
    throw new BridgeError("INTERNAL", `The server returned an invalid export id "${id}".`);
  }
  const status = String(root.status ?? "");
  const items = Array.isArray(root.items) ? root.items.map(normalizeExportItem) : [];
  const progress = isRecord(root.progress) ? root.progress : {};
  const count = (value: unknown): number => optionalNumber(value) ?? 0;
  return {
    id,
    documentId: optionalText(root.documentId) ?? "",
    sessionId: optionalText(root.sessionId) ?? "",
    status: (EXPORT_STATUSES as readonly string[]).includes(status)
      ? (status as ExportSession["status"])
      : "failed",
    createdAt: optionalText(root.createdAt) ?? "",
    updatedAt: optionalText(root.updatedAt) ?? "",
    ...(optionalText(root.finishedAt) === undefined
      ? {}
      : { finishedAt: optionalText(root.finishedAt) }),
    items,
    progress: {
      total: count(progress.total) || items.length,
      queued: count(progress.queued),
      running: count(progress.running),
      completed: count(progress.completed),
      skipped: count(progress.skipped),
      failed: count(progress.failed),
      cancelled: count(progress.cancelled),
    },
    ...(isRecord(root.options) ? { options: root.options as ExportSession["options"] } : {}),
  };
}

export function normalizeCacheStatus(value: unknown): CacheStatus {
  const root = record(unwrap(value, "cache status"), "cache status");
  return {
    home: optionalText(root.home) ?? "",
    totalBytes: optionalNumber(root.totalBytes) ?? 0,
    documentCount: optionalNumber(root.documentCount) ?? 0,
    artifactCount: optionalNumber(root.artifactCount) ?? 0,
    entryCount: optionalNumber(root.entryCount) ?? 0,
    documents: Array.isArray(root.documents)
      ? root.documents.filter(isRecord).map((doc) => ({
          documentId: optionalText(doc.documentId) ?? "",
          documentName: optionalText(doc.documentName) ?? "Unknown document",
          bytes: optionalNumber(doc.bytes) ?? 0,
          artifactCount: optionalNumber(doc.artifactCount) ?? 0,
          entryCount: optionalNumber(doc.entryCount) ?? 0,
          ...(optionalText(doc.updatedAt) === undefined
            ? {}
            : { updatedAt: optionalText(doc.updatedAt) }),
        }))
      : [],
  };
}

export function normalizeServerStatus(value: unknown): ServerStatus {
  const root = record(unwrap(value, "status"), "status");
  return {
    name: optionalText(root.name) ?? "FigBridge",
    version: optionalText(root.version) ?? "unknown",
    protocolVersion: optionalNumber(root.protocolVersion) ?? 0,
    port: optionalNumber(root.port) ?? 0,
    uptimeSeconds: optionalNumber(root.uptimeSeconds) ?? 0,
    sessions: normalizeSessions(root.sessions),
    cache: normalizeCacheStatus(root.cache),
    pairing: isRecord(root.pairing)
      ? {
          available: root.pairing.available === true,
          ...(optionalText(root.pairing.expiresAt) === undefined
            ? {}
            : { expiresAt: optionalText(root.pairing.expiresAt) }),
        }
      : { available: false },
    limits: isRecord(root.limits)
      ? (root.limits as unknown as ServerStatus["limits"])
      : { pollTimeoutMs: 0, jobTimeoutMs: 0, maxArtifactBytes: 0, maxQueueSize: 0 },
  };
}

export interface SearchMatch {
  type: "page" | "screen" | "section" | "component";
  id: string;
  name: string;
  pageId?: string;
  pageName?: string;
  nodeType?: string;
  path?: string[];
}

export function normalizeSearch(value: unknown): SearchMatch[] {
  const root = isRecord(value) ? value : {};
  const list = Array.isArray(value)
    ? value
    : Array.isArray(root.results)
      ? root.results
      : Array.isArray(root.matches)
        ? root.matches
        : [];
  const results: SearchMatch[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const id = optionalText(entry.id) ?? optionalText(entry.nodeId);
    const name = optionalText(entry.name);
    if (id === undefined || name === undefined) continue;
    const rawType = optionalText(entry.type) ?? "screen";
    const type: SearchMatch["type"] =
      rawType === "page" || rawType === "section" || rawType === "component" ? rawType : "screen";
    results.push({
      type,
      id,
      name,
      ...(optionalText(entry.pageId) === undefined ? {} : { pageId: optionalText(entry.pageId) }),
      ...(optionalText(entry.pageName) === undefined
        ? {}
        : { pageName: optionalText(entry.pageName) }),
      ...(optionalText(entry.nodeType) === undefined
        ? {}
        : { nodeType: optionalText(entry.nodeType) }),
      ...(Array.isArray(entry.path)
        ? { path: entry.path.filter((part): part is string => typeof part === "string") }
        : {}),
    });
  }
  return results;
}

export interface NodeDesignResult {
  design: unknown;
  supplement?: NodeSupplement;
  summary?: NodeSummary;
}

export function normalizeNodeDesign(value: unknown): NodeDesignResult {
  const root = record(unwrap(value, "node design"), "node design");
  const design = root.design ?? root;
  return {
    design,
    ...(isRecord(root.supplement)
      ? { supplement: root.supplement as unknown as NodeSupplement }
      : {}),
    ...(isRecord(root.summary) ? { summary: root.summary as unknown as NodeSummary } : {}),
  };
}
