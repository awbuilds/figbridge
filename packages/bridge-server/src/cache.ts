import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { FastifyBaseLogger } from "fastify";
import {
  BridgeError,
  CACHE_SCHEMA_VERSION,
  CacheDocumentIndexSchema,
  DOCUMENT_ID_PATTERN,
  type ArtifactKind,
  type CacheArtifact,
  type CacheDocumentIndex,
  type CacheEntry,
  type CacheStatus,
  type ExportSession,
} from "@figbridge/shared";
import {
  copyFileAtomic,
  directorySize,
  ensureDirSecure,
  sha256File,
  getDocumentArtifactPath,
  getDocumentCachePaths,
  getDocumentExportPath,
  getDocumentSnapshotPath,
  listDirectory,
  nowIso,
  pathExists,
  readJsonFile,
  removePath,
  safeJoin,
  writeJsonFileAtomic,
} from "@figbridge/shared/node";

const MAX_CACHE_ENTRIES = 50_000;
const PERSIST_DEBOUNCE_MS = 25;

export interface ArtifactCommitInput {
  documentId: string;
  documentName?: string;
  tempPath: string;
  sha256: string;
  size: number;
  mime: string;
  kind: ArtifactKind;
  name?: string;
}

export interface CacheFindQuery {
  nodeId: string;
  format: string;
  settingsKey?: string;
  fingerprint?: string;
}

export interface CacheHit {
  entry: CacheEntry;
  artifact: CacheArtifact;
}

export interface StoredArtifact {
  path: string;
  sha256: string;
  size: number;
  mime: string;
  kind: ArtifactKind;
  name?: string;
}

export interface CacheClearOptions {
  documentId?: string;
  all?: boolean;
  olderThanDays?: number;
}

export interface CacheClearResult {
  removed: Array<{ documentId: string; bytes: number }>;
  totalBytes: number;
}

function looksLikeExportSession(value: unknown): value is ExportSession {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<ExportSession>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.documentId === "string" &&
    typeof candidate.status === "string" &&
    Array.isArray(candidate.items) &&
    typeof candidate.createdAt === "string"
  );
}

/**
 * Content-addressed artifact store plus a per-document index that remembers
 * which node/format/settings/fingerprint an artifact belongs to.
 *
 * Artifacts are written through a temporary file in the same directory and
 * renamed, so a partial artifact is never visible. Index writes are coalesced
 * and serialized per document.
 */
export class ArtifactCache {
  private readonly indices = new Map<string, CacheDocumentIndex>();
  private readonly dirty = new Set<string>();
  private readonly chains = new Map<string, Promise<void>>();
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly home: string,
    private readonly log: FastifyBaseLogger,
  ) {}

  get root(): string {
    return path.join(this.home, "cache");
  }

  /** Ensures a document's cache directories exist and returns its paths. */
  async ensureDocument(documentId: string): Promise<void> {
    const paths = getDocumentCachePaths(this.home, documentId);
    await Promise.all([
      ensureDirSecure(paths.root),
      ensureDirSecure(paths.artifacts),
      ensureDirSecure(paths.exports),
      ensureDirSecure(paths.snapshots),
    ]);
  }

  async commitArtifact(input: ArtifactCommitInput): Promise<CacheArtifact> {
    if (!/^[a-f0-9]{64}$/.test(input.sha256)) {
      throw new BridgeError("INTERNAL", "Refusing to commit an artifact with an invalid digest.");
    }
    const paths = getDocumentCachePaths(this.home, input.documentId);
    await ensureDirSecure(paths.artifacts);
    const target = getDocumentArtifactPath(this.home, input.documentId, input.sha256);

    try {
      const existing = await fs.stat(target);
      if (existing.size === input.size) {
        // Same length is not proof of the same bytes: a corrupted or replaced file
        // must not win over a freshly uploaded, correctly hashed artifact.
        const existingDigest = await sha256File(target).catch(() => "");
        if (existingDigest === input.sha256) {
          await fs.rm(input.tempPath, { force: true });
        } else {
          await fs.rm(target, { force: true });
          await fs.rename(input.tempPath, target);
        }
      } else {
        await fs.rm(target, { force: true });
        await fs.rename(input.tempPath, target);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        await fs.rm(input.tempPath, { force: true }).catch(() => undefined);
        throw new BridgeError("INTERNAL", "Failed to commit an artifact to the cache.", {
          details: { documentId: input.documentId },
          cause: error,
        });
      }
      try {
        await fs.rename(input.tempPath, target);
      } catch (renameError) {
        if ((renameError as NodeJS.ErrnoException).code !== "EXDEV") {
          await fs.rm(input.tempPath, { force: true }).catch(() => undefined);
          throw new BridgeError("INTERNAL", "Failed to move an artifact into the cache.", {
            details: { documentId: input.documentId },
            cause: renameError,
          });
        }
        await copyFileAtomic(input.tempPath, target, 0o600);
        await fs.rm(input.tempPath, { force: true }).catch(() => undefined);
      }
    }
    await fs.chmod(target, 0o600).catch(() => undefined);

    const index = await this.getIndex(input.documentId, input.documentName);
    if (input.documentName !== undefined && input.documentName !== index.documentName) {
      index.documentName = input.documentName;
    }
    const artifact: CacheArtifact = {
      sha256: input.sha256,
      size: input.size,
      mime: input.mime,
      kind: input.kind,
      ...(input.name === undefined ? {} : { name: input.name }),
      createdAt: nowIso(),
    };
    index.artifacts[input.sha256] = artifact;
    this.schedule(input.documentId);
    return artifact;
  }

  async recordEntries(documentId: string, entries: readonly CacheEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const index = await this.getIndex(documentId);
    index.entries.push(...entries);
    if (index.entries.length > MAX_CACHE_ENTRIES) {
      index.entries.splice(0, index.entries.length - MAX_CACHE_ENTRIES);
    }
    this.schedule(documentId);
  }

  /** Finds the newest verified artifact for a node/format/settings/fingerprint tuple. */
  async findArtifact(documentId: string, query: CacheFindQuery): Promise<CacheHit | null> {
    const [first] = await this.findAll(documentId, query);
    return first ?? null;
  }

  /** Finds every verified artifact matching a tuple (used for multi-file assets). */
  async findAll(documentId: string, query: CacheFindQuery): Promise<CacheHit[]> {
    const index = await this.getIndex(documentId);
    const matches = index.entries.filter(
      (entry) =>
        entry.nodeId === query.nodeId &&
        entry.format === query.format &&
        (query.settingsKey === undefined || entry.settingsKey === query.settingsKey) &&
        (query.fingerprint === undefined || entry.fingerprint === query.fingerprint),
    );
    matches.sort((left, right) => right.createdAt.localeCompare(left.createdAt));

    const hits: CacheHit[] = [];
    for (const entry of matches) {
      const artifact = index.artifacts[entry.artifactSha256];
      if (artifact === undefined) continue;
      if (!(await this.verifyArtifact(documentId, artifact))) {
        this.log.warn(
          { documentId, sha256: artifact.sha256 },
          "Cached artifact is missing or truncated; treating as a cache miss.",
        );
        delete index.artifacts[artifact.sha256];
        this.schedule(documentId);
        continue;
      }
      hits.push({ entry, artifact });
    }
    return hits;
  }

  /** Returns a verified on-disk artifact; throws CACHE_MISS otherwise. */
  async readArtifact(documentId: string, sha256: string): Promise<StoredArtifact> {
    const index = await this.getIndex(documentId);
    const artifact = index.artifacts[sha256];
    if (artifact === undefined) {
      throw new BridgeError("CACHE_MISS", "That artifact is not in the local cache.", {
        details: { documentId, sha256 },
      });
    }
    if (!(await this.verifyArtifact(documentId, artifact))) {
      delete index.artifacts[sha256];
      this.schedule(documentId);
      throw new BridgeError("CACHE_MISS", "The cached artifact is missing or corrupt.", {
        details: { documentId, sha256 },
      });
    }
    const file = getDocumentArtifactPath(this.home, documentId, sha256);
    if (!(await pathExists(file))) {
      throw new BridgeError("CACHE_MISS", "The cached artifact disappeared.", {
        details: { documentId, sha256 },
      });
    }
    return {
      path: file,
      sha256: artifact.sha256,
      size: artifact.size,
      mime: artifact.mime,
      kind: artifact.kind,
      ...(artifact.name === undefined ? {} : { name: artifact.name }),
    };
  }

  async listDocumentIds(): Promise<string[]> {
    const names = await listDirectory(this.root);
    return names.filter((name) => DOCUMENT_ID_PATTERN.test(name)).sort();
  }

  async status(): Promise<CacheStatus> {
    await this.flush();
    const status: CacheStatus = {
      home: this.home,
      totalBytes: 0,
      documentCount: 0,
      artifactCount: 0,
      entryCount: 0,
      documents: [],
    };
    for (const documentId of await this.listDocumentIds()) {
      const paths = getDocumentCachePaths(this.home, documentId);
      const bytes = await directorySize(paths.artifacts);
      const index = this.indices.get(documentId) ?? (await this.readIndexFile(documentId));
      let artifactCount: number;
      let entryCount: number;
      if (index === null) {
        const files = await listDirectory(paths.artifacts);
        artifactCount = files.filter((name) => !name.startsWith(".")).length;
        entryCount = 0;
      } else {
        artifactCount = Object.keys(index.artifacts).length;
        entryCount = index.entries.length;
      }
      status.documents.push({
        documentId,
        documentName: index?.documentName ?? documentId,
        bytes,
        artifactCount,
        entryCount,
        ...(index === null ? {} : { updatedAt: index.updatedAt }),
      });
      status.totalBytes += bytes;
      status.artifactCount += artifactCount;
      status.entryCount += entryCount;
      status.documentCount += 1;
    }
    return status;
  }

  async clear(options: CacheClearOptions): Promise<CacheClearResult> {
    const result: CacheClearResult = { removed: [], totalBytes: 0 };
    await this.flush();

    let targets: string[];
    if (options.documentId !== undefined) {
      targets = [options.documentId];
    } else if (options.all === true) {
      targets = await this.listDocumentIds();
    } else if (options.olderThanDays !== undefined) {
      const cutoff = Date.now() - options.olderThanDays * 24 * 60 * 60 * 1000;
      targets = [];
      for (const documentId of await this.listDocumentIds()) {
        const index = this.indices.get(documentId) ?? (await this.readIndexFile(documentId));
        const updatedAt = index === null ? 0 : Date.parse(index.updatedAt);
        if (!Number.isFinite(updatedAt) || updatedAt <= cutoff) targets.push(documentId);
      }
    } else {
      throw new BridgeError(
        "BAD_REQUEST",
        "Specify documentId, all or olderThanDays to clear the cache.",
      );
    }

    for (const documentId of targets) {
      if (!DOCUMENT_ID_PATTERN.test(documentId)) {
        throw new BridgeError("PATH_UNSAFE", "Invalid document id in cache clear.", {
          details: { documentId },
        });
      }
      const paths = getDocumentCachePaths(this.home, documentId);
      if (!(await pathExists(paths.root))) {
        this.indices.delete(documentId);
        this.dirty.delete(documentId);
        continue;
      }
      const bytes = await directorySize(paths.root);
      await removePath(paths.root);
      this.indices.delete(documentId);
      this.dirty.delete(documentId);
      result.removed.push({ documentId, bytes });
      result.totalBytes += bytes;
    }
    return result;
  }

  async writeSnapshot(documentId: string, name: string, value: unknown): Promise<void> {
    const file = getDocumentSnapshotPath(this.home, documentId, name);
    await writeJsonFileAtomic(file, value);
  }

  async readSnapshot<T>(documentId: string, name: string): Promise<T | null> {
    const file = getDocumentSnapshotPath(this.home, documentId, name);
    try {
      return await readJsonFile<T>(file);
    } catch (error) {
      if (error instanceof BridgeError && error.code === "CACHE_CORRUPT") {
        this.log.warn({ documentId, name }, "Cache snapshot is corrupt.");
      }
      throw error;
    }
  }

  async writeExportSession(session: ExportSession): Promise<void> {
    const file = getDocumentExportPath(this.home, session.documentId, session.id);
    await writeJsonFileAtomic(file, session);
  }

  async readExportSession(documentId: string, exportId: string): Promise<ExportSession | null> {
    const file = getDocumentExportPath(this.home, documentId, exportId);
    try {
      const value = await readJsonFile<unknown>(file);
      if (value === null) return null;
      return looksLikeExportSession(value) ? value : null;
    } catch (error) {
      this.log.warn({ documentId, exportId }, "Stored export session is unreadable.");
      if (error instanceof BridgeError && error.code === "CACHE_CORRUPT") return null;
      throw error;
    }
  }

  async listExportSessions(documentId: string): Promise<ExportSession[]> {
    const paths = getDocumentCachePaths(this.home, documentId);
    const files = (await listDirectory(paths.exports)).filter((name) => name.endsWith(".json"));
    const sessions: ExportSession[] = [];
    for (const file of files) {
      const exportId = file.slice(0, -".json".length);
      const session = await this.readExportSession(documentId, exportId);
      if (session !== null) sessions.push(session);
    }
    return sessions.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async findExportSession(exportId: string): Promise<ExportSession | null> {
    for (const documentId of await this.listDocumentIds()) {
      const session = await this.readExportSession(documentId, exportId);
      if (session !== null) return session;
    }
    return null;
  }

  async flush(): Promise<void> {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const pending = [...this.dirty];
    this.dirty.clear();
    await Promise.all(pending.map((documentId) => this.persist(documentId)));
  }

  /** Drops temp upload files left behind by a crashed process. */
  async cleanupTempFiles(documentId: string, maxAgeMs = 60 * 60 * 1000): Promise<void> {
    const paths = getDocumentCachePaths(this.home, documentId);
    const cutoff = Date.now() - maxAgeMs;
    for (const name of await listDirectory(paths.artifacts)) {
      if (!name.startsWith(".tmp-")) continue;
      const file = safeJoin(paths.artifacts, name);
      try {
        const stat = await fs.stat(file);
        if (stat.mtimeMs <= cutoff) await fs.rm(file, { force: true });
      } catch {
        // The upload may have completed concurrently; nothing to clean.
      }
    }
  }

  /** Builds the temp path for an in-flight upload (same filesystem as the cache). */
  async createTempPath(documentId: string): Promise<string> {
    const paths = getDocumentCachePaths(this.home, documentId);
    await ensureDirSecure(paths.artifacts);
    return safeJoin(paths.artifacts, `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  }

  private schedule(documentId: string): void {
    this.dirty.add(documentId);
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush().catch(() => undefined);
    }, PERSIST_DEBOUNCE_MS);
    this.flushTimer.unref();
  }

  private persist(documentId: string): Promise<void> {
    const index = this.indices.get(documentId);
    if (index === undefined) return Promise.resolve();
    index.updatedAt = nowIso();
    const previous = this.chains.get(documentId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const file = getDocumentCachePaths(this.home, documentId).index;
        try {
          await writeJsonFileAtomic(file, index);
        } catch (error) {
          this.log.error(
            { documentId, error: error instanceof Error ? error.message : "unknown" },
            "Failed to persist the cache index.",
          );
          throw error;
        }
      });
    this.chains.set(documentId, next);
    return next;
  }

  private async getIndex(documentId: string, documentName?: string): Promise<CacheDocumentIndex> {
    const existing = this.indices.get(documentId);
    if (existing !== undefined) return existing;
    const loaded = await this.readIndexFile(documentId);
    const index: CacheDocumentIndex = loaded ?? {
      schemaVersion: CACHE_SCHEMA_VERSION,
      documentId,
      documentName: documentName ?? documentId,
      updatedAt: nowIso(),
      artifacts: {},
      entries: [],
    };
    if (documentName !== undefined) index.documentName = documentName;
    this.indices.set(documentId, index);
    return index;
  }

  private async readIndexFile(documentId: string): Promise<CacheDocumentIndex | null> {
    const file = getDocumentCachePaths(this.home, documentId).index;
    let raw: unknown;
    try {
      raw = await readJsonFile<unknown>(file);
    } catch (error) {
      this.log.warn({ documentId }, "Cache index is corrupt; starting a fresh index.");
      if (error instanceof BridgeError && error.code === "CACHE_CORRUPT") return null;
      throw error;
    }
    if (raw === null) return null;
    const parsed = CacheDocumentIndexSchema.safeParse(raw);
    if (!parsed.success) {
      this.log.warn({ documentId }, "Cache index has an unexpected shape; starting a fresh index.");
      return null;
    }
    return parsed.data;
  }

  private async verifyArtifact(documentId: string, artifact: CacheArtifact): Promise<boolean> {
    const file = getDocumentArtifactPath(this.home, documentId, artifact.sha256);
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size !== artifact.size) return false;
      return (await sha256File(file)) === artifact.sha256;
    } catch {
      return false;
    }
  }
}
