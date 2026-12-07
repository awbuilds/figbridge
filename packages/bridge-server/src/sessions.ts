import { randomBytes } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { BridgeError, DEVICE_TOKEN_BYTES, SESSION_TOKEN_BYTES } from "@figbridge/shared";
import type { PluginDocumentDescriptor, SessionInfo, SessionState } from "@figbridge/shared";
import { hashToken, randomToken, verifyTokenHash } from "./auth.js";
import type { BridgeTimings } from "./config.js";
import { boundedPush, STATE_LIMITS } from "./state.js";
import type { DeviceRecord, SessionRecord, StateStore } from "./state.js";

const LAST_SEEN_PERSIST_INTERVAL_MS = 15_000;

export interface DeviceInfo {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string;
  pluginVersion?: string;
  revoked: boolean;
}

export interface IssuedSession {
  session: SessionRecord;
  token: string;
}

export interface CreateSessionInput {
  deviceId?: string;
  document: PluginDocumentDescriptor;
  pluginVersion: string;
  clientName?: string;
  deviceName?: string;
}

export interface CreateDeviceInput {
  name?: string;
  pluginVersion?: string;
}

function newId(prefix: "ses" | "dev"): string {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}

/**
 * Owns paired devices and live sessions. Everything is held in memory for fast
 * authentication and mirrored to `state/` as token hashes plus descriptors.
 */
export class SessionRegistry {
  private readonly sessions: SessionRecord[];
  private readonly devices: DeviceRecord[];
  private readonly lastPersistedAt = new Map<string, number>();

  constructor(
    private readonly state: StateStore,
    private readonly timings: BridgeTimings,
    private readonly log: FastifyBaseLogger,
    sessions: SessionRecord[],
    devices: DeviceRecord[],
  ) {
    this.sessions = sessions;
    this.devices = devices;
    this.prune();
  }

  /** Removes records that are well past retention. Never touches live sessions. */
  prune(now: number = Date.now()): void {
    const cutoff = now - this.timings.sessionRetentionMs;
    const keptSessions = this.sessions.filter((session) => {
      if (session.revokedAt === undefined) return true;
      const revokedAt = Date.parse(session.revokedAt);
      return Number.isFinite(revokedAt) && revokedAt >= cutoff;
    });
    this.sessions.length = 0;
    this.sessions.push(...keptSessions);

    const keptDevices = this.devices.filter((device) => {
      if (device.revokedAt === undefined) return true;
      const revokedAt = Date.parse(device.revokedAt);
      if (!Number.isFinite(revokedAt) || revokedAt < cutoff) return false;
      return true;
    });
    this.devices.length = 0;
    this.devices.push(...keptDevices);
  }

  stateOf(session: SessionRecord, now: number = Date.now()): SessionState {
    if (this.isDeviceRevoked(session.deviceId) || session.revokedAt !== undefined) return "offline";
    const lastSeen = Date.parse(session.lastSeenAt);
    if (!Number.isFinite(lastSeen)) return "offline";
    const age = now - lastSeen;
    if (age <= this.timings.heartbeatTimeoutMs) return "online";
    if (age <= this.timings.staleSessionMs) return "stale";
    return "offline";
  }

  isOnline(session: SessionRecord, now: number = Date.now()): boolean {
    return this.stateOf(session, now) === "online";
  }

  toInfo(session: SessionRecord, now: number = Date.now()): SessionInfo {
    return {
      id: session.id,
      ...(session.deviceId === undefined ? {} : { deviceId: session.deviceId }),
      documentId: session.documentId,
      documentName: session.documentName,
      pageCount: session.pageCount,
      currentPageName: session.currentPageName,
      state: this.stateOf(session, now),
      connectedAt: session.connectedAt,
      lastSeenAt: session.lastSeenAt,
      pluginVersion: session.pluginVersion,
      ...(session.clientName === undefined ? {} : { clientName: session.clientName }),
    };
  }

  /** Visible sessions only: revoked sessions and revoked devices are hidden. */
  list(now: number = Date.now()): SessionInfo[] {
    return this.sessions
      .filter(
        (session) => session.revokedAt === undefined && !this.isDeviceRevoked(session.deviceId),
      )
      .sort((left, right) => right.lastSeenAt.localeCompare(left.lastSeenAt))
      .map((session) => this.toInfo(session, now));
  }

  onlineSessions(now: number = Date.now()): SessionRecord[] {
    return this.sessions.filter((session) => this.isOnline(session, now));
  }

  get(sessionId: string): SessionRecord | undefined {
    return this.sessions.find((session) => session.id === sessionId);
  }

  async createDevice(
    input: CreateDeviceInput = {},
  ): Promise<{ device: DeviceRecord; token: string }> {
    const now = new Date().toISOString();
    const token = randomToken(DEVICE_TOKEN_BYTES);
    const device: DeviceRecord = {
      id: newId("dev"),
      name: input.name?.trim() || "Figma Desktop",
      tokenHash: hashToken(token),
      createdAt: now,
      lastSeenAt: now,
      ...(input.pluginVersion === undefined ? {} : { pluginVersion: input.pluginVersion }),
    };
    boundedPush(this.devices, device, STATE_LIMITS.sessions);
    await this.state.saveDevices(this.devices);
    return { device, token };
  }

  async authenticateDevice(token: string): Promise<DeviceRecord> {
    const device = this.devices.find((candidate) => verifyTokenHash(token, candidate.tokenHash));
    if (device === undefined) {
      throw new BridgeError("UNAUTHORIZED", "Unknown device token. Pair the plugin again.");
    }
    if (device.revokedAt !== undefined) {
      throw new BridgeError("DEVICE_REVOKED", "This device has been disconnected. Pair it again.");
    }
    await this.touchDevice(device);
    return device;
  }

  async touchDevice(device: DeviceRecord): Promise<void> {
    const now = Date.now();
    device.lastSeenAt = new Date(now).toISOString();
    try {
      await this.state.saveDevices(this.devices);
    } catch (error) {
      this.log.warn(
        { error: error instanceof Error ? error.message : "unknown" },
        "Could not persist the device heartbeat.",
      );
    }
  }

  async createSession(input: CreateSessionInput): Promise<IssuedSession> {
    const now = new Date();
    const token = randomToken(SESSION_TOKEN_BYTES);
    const session: SessionRecord = {
      id: newId("ses"),
      ...(input.deviceId === undefined ? {} : { deviceId: input.deviceId }),
      documentId: input.document.localId,
      documentName: input.document.name,
      pageCount: input.document.pageCount,
      currentPageName: input.document.currentPageName,
      tokenHash: hashToken(token),
      connectedAt: now.toISOString(),
      lastSeenAt: now.toISOString(),
      pluginVersion: input.pluginVersion,
      ...(input.clientName === undefined ? {} : { clientName: input.clientName }),
    };

    // A device reconnecting to the same document must not leave a ghost session
    // that still accepts work.
    if (input.deviceId !== undefined) {
      for (const existing of this.sessions) {
        if (
          existing.revokedAt === undefined &&
          existing.deviceId === input.deviceId &&
          existing.documentId === input.document.localId
        ) {
          existing.revokedAt = now.toISOString();
        }
      }
    }

    boundedPush(this.sessions, session, STATE_LIMITS.sessions);
    await this.state.saveSessions(this.sessions);
    return { session, token };
  }

  async authenticateSession(token: string): Promise<SessionRecord> {
    const session = this.sessions.find((candidate) => verifyTokenHash(token, candidate.tokenHash));
    if (session === undefined) {
      throw new BridgeError("UNAUTHORIZED", "Unknown or expired session token.");
    }
    if (this.isDeviceRevoked(session.deviceId)) {
      throw new BridgeError("DEVICE_REVOKED", "This device has been disconnected. Pair it again.");
    }
    if (session.revokedAt !== undefined) {
      throw new BridgeError(
        "SESSION_REVOKED",
        "This session has been revoked. Reconnect the plugin.",
      );
    }
    return session;
  }

  /** Updates lastSeenAt, persisting at most once every 15s per session. */
  async touch(session: SessionRecord): Promise<void> {
    const now = Date.now();
    session.lastSeenAt = new Date(now).toISOString();
    const last = this.lastPersistedAt.get(session.id) ?? 0;
    if (now - last < LAST_SEEN_PERSIST_INTERVAL_MS) return;
    this.lastPersistedAt.set(session.id, now);
    try {
      await this.state.saveSessions(this.sessions);
    } catch (error) {
      this.log.warn(
        { error: error instanceof Error ? error.message : "unknown" },
        "Could not persist the session heartbeat.",
      );
    }
  }

  async revokeSession(sessionId: string): Promise<boolean> {
    const session = this.get(sessionId);
    if (session === undefined) return false;
    if (session.revokedAt === undefined) {
      session.revokedAt = new Date().toISOString();
      await this.state.saveSessions(this.sessions);
    }
    return true;
  }

  async revokeAll(): Promise<{ devices: number; sessions: number }> {
    const now = new Date().toISOString();
    let devices = 0;
    for (const device of this.devices) {
      if (device.revokedAt === undefined) {
        device.revokedAt = now;
        devices += 1;
      }
    }
    let sessions = 0;
    for (const session of this.sessions) {
      if (session.revokedAt === undefined) {
        session.revokedAt = now;
        sessions += 1;
      }
    }
    await Promise.all([
      this.state.saveDevices(this.devices),
      this.state.saveSessions(this.sessions),
    ]);
    return { devices, sessions };
  }

  listDevices(): DeviceInfo[] {
    return [...this.devices]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((device) => ({
        id: device.id,
        name: device.name,
        createdAt: device.createdAt,
        lastSeenAt: device.lastSeenAt,
        ...(device.pluginVersion === undefined ? {} : { pluginVersion: device.pluginVersion }),
        revoked: device.revokedAt !== undefined,
      }));
  }

  /**
   * Resolves the document session for a CLI route: an explicit id wins,
   * otherwise exactly one online session is required.
   */
  resolve(explicitSessionId?: string): SessionRecord {
    if (explicitSessionId !== undefined) {
      const session = this.get(explicitSessionId);
      if (session === undefined) {
        throw new BridgeError("BAD_REQUEST", "Unknown session id.", {
          details: { sessionId: explicitSessionId, availableSessions: this.availableIds() },
        });
      }
      if (this.isDeviceRevoked(session.deviceId) || session.revokedAt !== undefined) {
        throw new BridgeError("SESSION_REVOKED", "That session has been revoked.", {
          details: { sessionId: session.id },
        });
      }
      return session;
    }

    const online = this.onlineSessions();
    const [only] = online;
    if (online.length === 1 && only !== undefined) return only;
    if (online.length === 0) {
      const known = this.sessions.filter(
        (session) => session.revokedAt === undefined && !this.isDeviceRevoked(session.deviceId),
      );
      throw new BridgeError("PLUGIN_OFFLINE", "No Figma plugin session is currently connected.", {
        details: {
          availableSessions: this.availableIds(),
          knownSessions: known.map((session) => this.toInfo(session)),
        },
      });
    }
    throw new BridgeError(
      "BAD_REQUEST",
      "More than one plugin session is online; pass ?session=.",
      {
        details: { availableSessions: this.availableIds() },
      },
    );
  }

  /**
   * Like resolve(), but falls back to a single known (possibly offline) session.
   * Used by cache-backed routes such as inventory and search.
   */
  resolveKnown(explicitSessionId?: string): SessionRecord {
    if (explicitSessionId !== undefined) return this.resolve(explicitSessionId);
    const online = this.onlineSessions();
    const [onlyOnline] = online;
    if (online.length === 1 && onlyOnline !== undefined) return onlyOnline;
    if (online.length > 1) {
      throw new BridgeError(
        "BAD_REQUEST",
        "More than one plugin session is online; pass ?session=.",
        {
          details: { availableSessions: this.availableIds() },
        },
      );
    }
    const known = this.sessions.filter(
      (session) => session.revokedAt === undefined && !this.isDeviceRevoked(session.deviceId),
    );
    const [onlyKnown] = known;
    if (known.length === 1 && onlyKnown !== undefined) return onlyKnown;
    if (known.length === 0) {
      throw new BridgeError("PLUGIN_OFFLINE", "No Figma plugin session is known.", {
        details: { availableSessions: [] },
      });
    }
    throw new BridgeError("BAD_REQUEST", "Several sessions are known; pass ?session=.", {
      details: { availableSessions: this.availableIds() },
    });
  }

  /** Picks a session that knows about a document, without requiring liveness. */
  resolveForDocument(documentId: string, explicitSessionId?: string): SessionRecord {
    if (explicitSessionId !== undefined) {
      const session = this.get(explicitSessionId);
      if (session === undefined) {
        throw new BridgeError("BAD_REQUEST", "Unknown session id.", {
          details: { sessionId: explicitSessionId, availableSessions: this.availableIds() },
        });
      }
      return session;
    }
    const candidates = this.sessions.filter(
      (session) =>
        session.documentId === documentId &&
        session.revokedAt === undefined &&
        !this.isDeviceRevoked(session.deviceId),
    );
    const online = candidates.filter((session) => this.isOnline(session));
    const chosen = online[0] ?? candidates[0];
    if (chosen === undefined) {
      throw new BridgeError("PLUGIN_OFFLINE", "No session is associated with that document.", {
        details: { documentId, availableSessions: this.availableIds() },
      });
    }
    return chosen;
  }

  availableIds(): string[] {
    return this.sessions
      .filter(
        (session) => session.revokedAt === undefined && !this.isDeviceRevoked(session.deviceId),
      )
      .map((session) => session.id);
  }

  private isDeviceRevoked(deviceId: string | undefined): boolean {
    if (deviceId === undefined) return false;
    const device = this.devices.find((candidate) => candidate.id === deviceId);
    return device !== undefined && device.revokedAt !== undefined;
  }
}
