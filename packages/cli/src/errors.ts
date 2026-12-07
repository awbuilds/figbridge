import { BridgeError, type BridgeErrorPayload, type ErrorCode } from "@figbridge/shared";

/** A BridgeError that also carries the server request id when one is known. */
export class CliBridgeError extends BridgeError {
  readonly requestId?: string;

  constructor(
    code: ErrorCode,
    message: string,
    options: {
      details?: Record<string, unknown>;
      retryable?: boolean;
      requestId?: string;
      cause?: unknown;
    } = {},
  ) {
    super(code, message, options);
    this.name = "CliBridgeError";
    if (options.requestId !== undefined) this.requestId = options.requestId;
  }
}

export function errorHint(code: ErrorCode | undefined): string | undefined {
  switch (code) {
    case "PLUGIN_OFFLINE":
      return "Open the FigBridge development plugin in Figma Desktop, or use --offline for cached data.";
    case "SERVER_UNAVAILABLE":
      return "Run `figbridge start` to launch the local bridge, then retry.";
    case "UNAUTHORIZED":
    case "SESSION_REVOKED":
    case "DEVICE_REVOKED":
      return "Run `figbridge start` to create the CLI token, or check FIGBRIDGE_TOKEN.";
    case "CACHE_MISS":
      return "Run the same export once without --offline (or refresh the inventory), then retry.";
    case "JOB_TIMEOUT":
      return "Retry with a larger --timeout, or select a smaller node.";
    case "OFFLINE":
      return "This command needs a live plugin session; remove --offline.";
    case "PAIRING_CODE_INVALID":
    case "PAIRING_CODE_EXPIRED":
      return "Run `figbridge connect` to create a fresh pairing code.";
    case "VALIDATION_FAILED":
      return "Check the command options with `figbridge <command> --help`.";
    default:
      return undefined;
  }
}

export function errorPayload(error: unknown, requestId?: string): BridgeErrorPayload {
  if (error instanceof BridgeError) {
    const rid = error instanceof CliBridgeError ? error.requestId : requestId;
    return {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
      ...(rid === undefined ? {} : { requestId: rid }),
      retryable: error.retryable,
    };
  }
  if (error instanceof Error) {
    return {
      code: "INTERNAL",
      message: error.message || "Unexpected internal error.",
      retryable: false,
    };
  }
  return { code: "INTERNAL", message: "Unexpected internal error.", retryable: false };
}

export function describeUnknown(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
