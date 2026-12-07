import { ZodError } from "zod";

export const ERROR_CODES = [
  "BAD_REQUEST",
  "VALIDATION_FAILED",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "RATE_LIMITED",
  "BODY_TOO_LARGE",
  "PAIRING_CODE_INVALID",
  "PAIRING_CODE_EXPIRED",
  "DEVICE_REVOKED",
  "SESSION_REVOKED",
  "PLUGIN_OFFLINE",
  "PROTOCOL_MISMATCH",
  "QUEUE_FULL",
  "JOB_TIMEOUT",
  "JOB_CANCELLED",
  "NODE_NOT_FOUND",
  "UNSUPPORTED_NODE",
  "UNSUPPORTED_FORMAT",
  "EXPORT_FAILED",
  "CACHE_MISS",
  "CACHE_CORRUPT",
  "OFFLINE",
  "SERVER_UNAVAILABLE",
  "PORT_IN_USE",
  "PATH_UNSAFE",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface BridgeErrorPayload {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
  requestId?: string;
  retryable?: boolean;
}

const HTTP_STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  RATE_LIMITED: 429,
  BODY_TOO_LARGE: 413,
  PAIRING_CODE_INVALID: 401,
  PAIRING_CODE_EXPIRED: 401,
  DEVICE_REVOKED: 401,
  SESSION_REVOKED: 401,
  PLUGIN_OFFLINE: 409,
  PROTOCOL_MISMATCH: 400,
  QUEUE_FULL: 503,
  JOB_TIMEOUT: 504,
  JOB_CANCELLED: 409,
  NODE_NOT_FOUND: 404,
  UNSUPPORTED_NODE: 422,
  UNSUPPORTED_FORMAT: 422,
  EXPORT_FAILED: 500,
  CACHE_MISS: 404,
  CACHE_CORRUPT: 500,
  OFFLINE: 409,
  SERVER_UNAVAILABLE: 503,
  PORT_IN_USE: 409,
  PATH_UNSAFE: 400,
  INTERNAL: 500,
};

const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "RATE_LIMITED",
  "QUEUE_FULL",
  "PLUGIN_OFFLINE",
  "JOB_TIMEOUT",
  "SERVER_UNAVAILABLE",
]);

export class BridgeError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;
  readonly retryable: boolean;
  readonly httpStatus: number;

  constructor(
    code: ErrorCode,
    message: string,
    options: { details?: Record<string, unknown>; retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "BridgeError";
    this.code = code;
    this.details = options.details;
    this.retryable = options.retryable ?? RETRYABLE.has(code);
    this.httpStatus = HTTP_STATUS[code];
  }
}

export function isBridgeError(value: unknown): value is BridgeError {
  return value instanceof BridgeError;
}

export function httpStatusForError(code: ErrorCode): number {
  return HTTP_STATUS[code];
}

export function isRetryableError(code: ErrorCode): boolean {
  return RETRYABLE.has(code);
}

export function toBridgeErrorPayload(error: unknown, requestId?: string): BridgeErrorPayload {
  if (error instanceof BridgeError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
      ...(requestId === undefined ? {} : { requestId }),
      retryable: error.retryable,
    };
  }

  if (error instanceof ZodError) {
    return {
      code: "VALIDATION_FAILED",
      message: "Request validation failed.",
      details: {
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
          code: issue.code,
        })),
      },
      ...(requestId === undefined ? {} : { requestId }),
      retryable: false,
    };
  }

  if (error instanceof Error) {
    return {
      code: "INTERNAL",
      message: error.message || "Unexpected internal error.",
      ...(requestId === undefined ? {} : { requestId }),
      retryable: false,
    };
  }

  return {
    code: "INTERNAL",
    message: "Unexpected internal error.",
    ...(requestId === undefined ? {} : { requestId }),
    retryable: false,
  };
}
