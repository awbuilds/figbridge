import { randomBytes } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { BridgeError, PAIRING_CODE_TTL_MS, PAIRING_MAX_ATTEMPTS } from "@figbridge/shared";
import type { PairingCodeValue } from "./auth.js";
import { generatePairingCode, normalizePairingCode, pairingCodeHash } from "./auth.js";
import { boundedPush, STATE_LIMITS } from "./state.js";
import type { PairingRecord, StateStore } from "./state.js";

export interface IssuedPairingCode {
  code: string;
  expiresAt: string;
}

function newPairingId(): string {
  return `pair_${randomBytes(8).toString("hex")}`;
}

/**
 * Single-use pairing codes. Only the SHA-256 of a normalized code is stored.
 * Creating a new code invalidates every older unused code so a screenshot of an
 * old code can never be replayed.
 */
export class PairingRegistry {
  private readonly records: PairingRecord[];
  private readonly ttlMs: number;

  constructor(
    private readonly state: StateStore,
    private readonly log: FastifyBaseLogger,
    records: PairingRecord[],
    ttlMs: number = PAIRING_CODE_TTL_MS,
  ) {
    this.records = records;
    this.ttlMs = ttlMs;
    this.prune();
  }

  async create(label?: string): Promise<IssuedPairingCode> {
    const now = new Date();
    const nowIso = now.toISOString();
    for (const record of this.records) {
      if (record.usedAt === undefined && record.invalidatedAt === undefined) {
        record.invalidatedAt = nowIso;
      }
    }

    const generated: PairingCodeValue = generatePairingCode();
    const record: PairingRecord = {
      id: newPairingId(),
      codeHash: generated.hash,
      createdAt: nowIso,
      expiresAt: new Date(now.getTime() + this.ttlMs).toISOString(),
      attempts: 0,
      ...(label === undefined ? {} : { label }),
    };
    boundedPush(this.records, record, STATE_LIMITS.pairing);
    await this.state.savePairing(this.records);
    return { code: generated.formatted, expiresAt: record.expiresAt };
  }

  /**
   * Consumes a code. A mismatch never reveals which part failed and consumes one
   * of five attempts on the active code.
   */
  async consume(input: string): Promise<PairingRecord> {
    const normalized = normalizePairingCode(input);
    if (normalized.length !== 8) {
      await this.registerFailure();
      throw new BridgeError("PAIRING_CODE_INVALID", "That pairing code is not valid.");
    }

    const hash = pairingCodeHash(normalized);
    const record = this.records.find(
      (candidate) =>
        candidate.usedAt === undefined &&
        candidate.invalidatedAt === undefined &&
        candidate.codeHash === hash,
    );

    if (record === undefined) {
      await this.registerFailure();
      throw new BridgeError("PAIRING_CODE_INVALID", "That pairing code is not valid.");
    }

    if (record.lockedAt !== undefined || record.attempts >= PAIRING_MAX_ATTEMPTS) {
      record.lockedAt ??= new Date().toISOString();
      await this.state.savePairing(this.records);
      throw new BridgeError(
        "PAIRING_CODE_INVALID",
        "Too many failed attempts for this pairing code.",
        {
          details: { locked: true },
        },
      );
    }

    if (Date.parse(record.expiresAt) <= Date.now()) {
      throw new BridgeError(
        "PAIRING_CODE_EXPIRED",
        "That pairing code has expired. Run `figbridge connect` again.",
      );
    }

    if (Date.parse(record.createdAt) > Date.now()) {
      throw new BridgeError("PAIRING_CODE_INVALID", "That pairing code is not valid yet.");
    }

    record.usedAt = new Date().toISOString();
    await this.state.savePairing(this.records);
    return record;
  }

  /** A code is available when it is unused, unlocked and unexpired. */
  available(now: number = Date.now()): PairingRecord | undefined {
    return this.records.find(
      (record) =>
        record.usedAt === undefined &&
        record.invalidatedAt === undefined &&
        record.lockedAt === undefined &&
        record.attempts < PAIRING_MAX_ATTEMPTS &&
        Date.parse(record.expiresAt) > now,
    );
  }

  prune(now: number = Date.now()): void {
    const cutoff = now - 24 * 60 * 60 * 1000;
    const kept = this.records.filter((record) => {
      const created = Date.parse(record.createdAt);
      return Number.isFinite(created) && created >= cutoff;
    });
    this.records.length = 0;
    this.records.push(...kept);
  }

  private async registerFailure(): Promise<void> {
    const active = this.available() ?? undefined;
    if (active === undefined) return;
    active.attempts += 1;
    if (active.attempts >= PAIRING_MAX_ATTEMPTS) {
      active.lockedAt = new Date().toISOString();
    }
    try {
      await this.state.savePairing(this.records);
    } catch (error) {
      this.log.warn(
        { error: error instanceof Error ? error.message : "unknown" },
        "Could not persist the pairing attempt counter.",
      );
    }
  }
}
