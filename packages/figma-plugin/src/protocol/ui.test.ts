import { describe, expect, it } from "vitest";
import {
  MainMessageSchema,
  UiMessageSchema,
  UiStateSchema,
  parseMainMessage,
  parseUiMessage,
  type UiState,
} from "./ui";

function sampleState(): UiState {
  return {
    connectionStatus: "online",
    serverUrl: "http://127.0.0.1:3846",
    pluginVersion: "0.0.1",
    protocolVersion: 1,
    serverVersion: "0.0.1",
    serverProtocolVersion: 1,
    documentName: "Doc",
    pageCount: 2,
    currentPageId: "0:1",
    currentPageName: "Page 1",
    hasDeviceToken: true,
    selectionCount: 1,
    selectionNames: ["Frame"],
    progress: { completed: 3, failed: 0, cancelled: 1 },
    canCancel: false,
    canPair: false,
    reconnectAttempt: 0,
    hint: "Run figbridge connect",
  };
}

describe("UI -> main messages", () => {
  it("accepts every supported action", () => {
    const messages = [
      { type: "pair", serverUrl: "http://127.0.0.1:3846", code: "ABCD1234" },
      { type: "connect" },
      { type: "disconnect" },
      { type: "forget" },
      { type: "cancel" },
      { type: "cancel", jobId: "job_12345678" },
      { type: "retry" },
      { type: "copyDiagnostics" },
    ];

    for (const message of messages) {
      expect(UiMessageSchema.safeParse(message).success).toBe(true);
      expect(parseUiMessage(message)).not.toBeNull();
    }
  });

  it("rejects unknown types, extra properties and empty pairing data", () => {
    expect(parseUiMessage({ type: "executeScript", code: "alert(1)" })).toBeNull();
    expect(
      parseUiMessage({
        type: "pair",
        serverUrl: "http://127.0.0.1:3846",
        code: "ABCD1234",
        extra: true,
      }),
    ).toBeNull();
    expect(parseUiMessage({ type: "pair", serverUrl: "", code: "ABCD1234" })).toBeNull();
    expect(
      parseUiMessage({ type: "pair", serverUrl: "http://127.0.0.1:3846", code: "A" }),
    ).toBeNull();
    expect(parseUiMessage("pair")).toBeNull();
    expect(parseUiMessage(null)).toBeNull();
  });
});

describe("main -> UI messages", () => {
  it("round-trips a validated state snapshot", () => {
    const message = { type: "state", state: sampleState() };
    expect(parseMainMessage(message)?.type).toBe("state");
    expect(MainMessageSchema.safeParse(message).success).toBe(true);
  });

  it("rejects state with unknown or missing fields", () => {
    const withExtra = { type: "state", state: { ...sampleState(), injected: "<script>" } };
    const { documentName: _documentName, ...missingRequired } = sampleState();
    expect(parseMainMessage(withExtra)).toBeNull();
    expect(UiStateSchema.safeParse(missingRequired).success).toBe(false);
  });

  it("bounds diagnostics text", () => {
    expect(parseMainMessage({ type: "diagnostics", text: "ok" })?.type).toBe("diagnostics");
    expect(parseMainMessage({ type: "diagnostics", text: "x".repeat(8_001) })).toBeNull();
  });
});
