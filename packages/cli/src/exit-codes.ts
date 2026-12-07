import { BridgeError } from "@figbridge/shared";

/** Process exit codes shared by every figbridge command. */
export const EXIT = {
  OK: 0,
  GENERAL: 1,
  USAGE: 2,
  SERVER_UNAVAILABLE: 3,
  PLUGIN_OFFLINE: 4,
  NOT_FOUND: 5,
  TIMEOUT: 6,
  CANCELLED: 7,
  VALIDATION: 8,
  AUTH: 9,
  CACHE_MISS: 10,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export function exitCodeForError(error: unknown): ExitCode {
  if (!(error instanceof BridgeError)) return EXIT.GENERAL;
  switch (error.code) {
    case "VALIDATION_FAILED":
    case "BAD_REQUEST":
    case "PATH_UNSAFE":
      return EXIT.VALIDATION;
    case "SERVER_UNAVAILABLE":
      return EXIT.SERVER_UNAVAILABLE;
    case "PLUGIN_OFFLINE":
    case "OFFLINE":
      return EXIT.PLUGIN_OFFLINE;
    case "NOT_FOUND":
    case "NODE_NOT_FOUND":
      return EXIT.NOT_FOUND;
    case "JOB_TIMEOUT":
      return EXIT.TIMEOUT;
    case "JOB_CANCELLED":
      return EXIT.CANCELLED;
    case "CACHE_MISS":
      return EXIT.CACHE_MISS;
    case "UNAUTHORIZED":
    case "FORBIDDEN":
    case "SESSION_REVOKED":
    case "DEVICE_REVOKED":
    case "PAIRING_CODE_INVALID":
    case "PAIRING_CODE_EXPIRED":
      return EXIT.AUTH;
    default:
      return EXIT.GENERAL;
  }
}
