import { z } from "zod";
import type { FastifyBaseLogger } from "fastify";
import { BridgeError } from "@figbridge/shared";
import type { FigbridgePaths } from "@figbridge/shared/node";
import { readJsonFile, writeJsonFileAtomic } from "@figbridge/shared/node";

/**
 * Persisted device/session/pairing records. Only SHA-256 token hashes are
 * stored; raw tokens live in the plugin and the CLI token file only.
 */
export interface DeviceRecord {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
  lastSeenAt: string;
  pluginVersion?: string;
  revokedAt?: string;
}

export interface SessionRecord {
  id: string;
  deviceId?: string;
  documentId: string;
  documentName: string;
  pageCount: number;
  currentPageName: string;
  tokenHash: string;
  connectedAt: string;
  lastSeenAt: string;
  pluginVersion: string;
  clientName?: string;
  revokedAt?: string;
}

export interface PairingRecord {
  id: string;
  codeHash: string;
  createdAt: string;
  expiresAt: string;
  attempts: number;
  usedAt?: string;
  lockedAt?: string;
  invalidatedAt?: string;
  label?: string;
}

const IsoString = z.string().min(1).max(64);

const DeviceRecordSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(200),
    tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
    createdAt: IsoString,
    lastSeenAt: IsoString,
    pluginVersion: z.string().min(1).max(64).optional(),
    revokedAt: IsoString.optional(),
  })
  .strict();

const SessionRecordSchema = z
  .object({
    id: z.string().min(1).max(128),
    deviceId: z.string().min(1).max(128).optional(),
    documentId: z.string().regex(/^doc_[a-z0-9]{8,64}$/),
    documentName: z.string().min(1).max(1000),
    pageCount: z.number().int().min(0).max(10_000),
    currentPageName: z.string().min(1).max(500),
    tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
    connectedAt: IsoString,
    lastSeenAt: IsoString,
    pluginVersion: z.string().min(1).max(64),
    clientName: z.string().min(1).max(200).optional(),
    revokedAt: IsoString.optional(),
  })
  .strict();

const PairingRecordSchema = z
  .object({
    id: z.string().min(1).max(128),
    codeHash: z.string().regex(/^[a-f0-9]{64}$/),
    createdAt: IsoString,
    expiresAt: IsoString,
    attempts: z.number().int().min(0).max(1000),
    usedAt: IsoString.optional(),
    lockedAt: IsoString.optional(),
    invalidatedAt: IsoString.optional(),
    label: z.string().min(1).max(200).optional(),
  })
  .strict();

const FileEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    records: z.array(z.unknown()).max(100_000),
  })
  .strict();

const MAX_PAIRING_RECORDS = 200;
const MAX_SESSION_RECORDS = 5_000;

export class StateStore {
  private readonly chains = new Map<string, Promise<void>>();

  constructor(
    private readonly paths: FigbridgePaths,
    private readonly log: FastifyBaseLogger,
  ) {}

  async loadDevices(): Promise<DeviceRecord[]> {
    return this.loadList(this.paths.devices, DeviceRecordSchema, "devices");
  }

  async loadSessions(): Promise<SessionRecord[]> {
    return this.loadList(this.paths.sessions, SessionRecordSchema, "sessions");
  }

  async loadPairing(): Promise<PairingRecord[]> {
    return this.loadList(this.paths.pairing, PairingRecordSchema, "pairing");
  }

  async saveDevices(records: readonly DeviceRecord[]): Promise<void> {
    return this.persist("devices", this.paths.devices, records);
  }

  async saveSessions(records: readonly SessionRecord[]): Promise<void> {
    return this.persist("sessions", this.paths.sessions, records);
  }

  async savePairing(records: readonly PairingRecord[]): Promise<void> {
    return this.persist("pairing", this.paths.pairing, records);
  }

  private async loadList<T>(file: string, schema: z.ZodType<T>, label: string): Promise<T[]> {
    let raw: unknown;
    try {
      raw = await readJsonFile<unknown>(file);
    } catch (error) {
      if (error instanceof BridgeError && error.code === "CACHE_CORRUPT") {
        this.log.warn({ file, label }, "State file is corrupt; starting from an empty state.");
        return [];
      }
      throw error;
    }
    if (raw === null) return [];

    const envelope = FileEnvelopeSchema.safeParse(raw);
    if (!envelope.success) {
      this.log.warn({ file, label }, "State file has an unexpected shape; ignoring it.");
      return [];
    }

    const records: T[] = [];
    for (const candidate of envelope.data.records) {
      const parsed = schema.safeParse(candidate);
      if (parsed.success) {
        records.push(parsed.data);
      } else {
        this.log.warn({ file, label }, "Dropping an invalid persisted record.");
      }
    }
    return records;
  }

  private persist(key: string, file: string, records: readonly unknown[]): Promise<void> {
    const previous = this.chains.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        try {
          await writeJsonFileAtomic(file, { schemaVersion: 1, records });
        } catch (error) {
          this.log.error(
            { file, error: error instanceof Error ? error.message : "unknown" },
            "Failed to persist state.",
          );
          throw error;
        }
      });
    this.chains.set(key, next);
    return next;
  }
}

export function boundedPush<T>(list: T[], item: T, max: number): void {
  list.push(item);
  if (list.length > max) {
    list.splice(0, list.length - max);
  }
}

export const STATE_LIMITS = {
  pairing: MAX_PAIRING_RECORDS,
  sessions: MAX_SESSION_RECORDS,
} as const;
