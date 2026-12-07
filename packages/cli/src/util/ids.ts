import {
  BridgeError,
  DOCUMENT_ID_PATTERN,
  EXPORT_ID_PATTERN,
  NODE_ID_PATTERN,
  SESSION_ID_PATTERN,
} from "@figbridge/shared";

export function assertNodeId(value: string): string {
  if (!NODE_ID_PATTERN.test(value)) {
    throw new BridgeError("VALIDATION_FAILED", `Invalid Figma node id "${value}".`, {
      details: { nodeId: value },
    });
  }
  return value;
}

export function assertSessionId(value: string): string {
  if (!SESSION_ID_PATTERN.test(value)) {
    throw new BridgeError("VALIDATION_FAILED", `Invalid session id "${value}".`, {
      details: { sessionId: value },
    });
  }
  return value;
}

export function assertExportId(value: string): string {
  if (!EXPORT_ID_PATTERN.test(value)) {
    throw new BridgeError("VALIDATION_FAILED", `Invalid export id "${value}".`, {
      details: { exportId: value },
    });
  }
  return value;
}

export function assertDocumentId(value: string): string {
  if (!DOCUMENT_ID_PATTERN.test(value)) {
    throw new BridgeError("VALIDATION_FAILED", `Invalid local document id "${value}".`, {
      details: { documentId: value },
    });
  }
  return value;
}

export function isSessionId(value: string): boolean {
  return SESSION_ID_PATTERN.test(value);
}
