import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import { CLI_TOKEN_BYTES, PAIRING_CODE_LENGTH } from "@figbridge/shared";
import { BridgeError } from "@figbridge/shared";
import { writeFileAtomic } from "@figbridge/shared/node";

/**
 * Pairing alphabet: no I, O, 0 or 1, so a code can be read aloud or typed from
 * a screenshot without ambiguity.
 */
export const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const PAIRING_HASH_DOMAIN = "figbridge-pairing-v1:";

export interface PairingCodeValue {
  /** Normalized code without separators, as hashed and stored. */
  code: string;
  /** Human-readable `XXXX-XXXX` form, shown once by the CLI. */
  formatted: string;
  /** SHA-256 of the code, the only form persisted. */
  hash: string;
}

export interface CliTokenInfo {
  token: string;
  path: string;
  created: boolean;
}

export function randomToken(bytes: number = CLI_TOKEN_BYTES): string {
  return randomBytes(bytes).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function hashesEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");
  if (leftBuffer.length === 0 || leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
}

/** Constant-time comparison of a presented token against a stored hash. */
export function verifyTokenHash(token: string, expectedHash: string): boolean {
  return hashesEqual(hashToken(token), expectedHash);
}

export function normalizePairingCode(input: string): string {
  return input
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

export function formatPairingCode(code: string): string {
  const normalized = normalizePairingCode(code);
  return `${normalized.slice(0, 4)}-${normalized.slice(4, PAIRING_CODE_LENGTH)}`;
}

export function pairingCodeHash(code: string): string {
  return hashToken(`${PAIRING_HASH_DOMAIN}${normalizePairingCode(code)}`);
}

export function generatePairingCode(): PairingCodeValue {
  // randomInt() rejects biased values internally, unlike randomBytes() % length.
  let code = "";
  for (let index = 0; index < PAIRING_CODE_LENGTH; index += 1) {
    code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
  }
  return { code, formatted: formatPairingCode(code), hash: pairingCodeHash(code) };
}

/** Extracts the token from an `Authorization: Bearer <token>` header. */
export function bearerToken(value: string | string[] | undefined): string | null {
  if (typeof value !== "string") return null;
  const match = /^Bearer[ ]+(\S+)$/i.exec(value.trim());
  return match?.[1] ?? null;
}

/**
 * Reads the CLI token, creating it with 32 random bytes (base64url, mode 0600)
 * on first use. A truncated or empty file is replaced: the CLI can always
 * recover by re-reading the file the server owns.
 */
export async function loadOrCreateCliToken(tokenPath: string): Promise<CliTokenInfo> {
  let existing: string | null = null;
  try {
    const linkStat = await fs.lstat(tokenPath);
    if (linkStat.isSymbolicLink()) {
      throw new BridgeError("INTERNAL", "The CLI token path must not be a symlink.", {
        details: { path: tokenPath },
      });
    }
    if (process.platform !== "win32" && typeof process.getuid === "function") {
      const stat = await fs.stat(tokenPath);
      if (stat.uid !== process.getuid()) {
        throw new BridgeError("INTERNAL", "The CLI token file is owned by another user.", {
          details: { path: tokenPath },
        });
      }
      if ((stat.mode & 0o077) !== 0) {
        await fs.chmod(tokenPath, 0o600);
      }
    }
    existing = (await fs.readFile(tokenPath, "utf8")).trim();
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw new BridgeError("INTERNAL", "Failed to read the CLI token file.", {
        details: { path: tokenPath },
        cause: error,
      });
    }
  }

  if (existing !== null && existing.length > 0) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(existing)) {
      throw new BridgeError(
        "INTERNAL",
        "The CLI token file is malformed. Delete it and run figbridge start again.",
        { details: { path: tokenPath } },
      );
    }
    return { token: existing, path: tokenPath, created: false };
  }

  const token = randomToken(CLI_TOKEN_BYTES);
  await writeFileAtomic(tokenPath, `${token}\n`, 0o600);
  return { token, path: tokenPath, created: true };
}
