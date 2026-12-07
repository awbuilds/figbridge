/**
 * Plugin UI. Render-only: no network access, no framework, no eval, no HTML
 * injection. All design-derived text is written with textContent.
 */

import { z } from "zod";

// Figma's plugin sandbox/iframe CSP does not allow dynamic code generation.
z.config({ jitless: true });

import {
  UiMessageSchema,
  parseMainMessage,
  type ConnectionStatus,
  type UiMessage,
  type UiState,
} from "./protocol/ui";

const STATUS_LABELS: Record<ConnectionStatus, string> = {
  starting: "Starting…",
  pairing_required: "Not paired",
  connecting: "Connecting…",
  online: "Connected",
  reconnecting: "Reconnecting…",
  server_unreachable: "Server unreachable",
  protocol_mismatch: "Protocol mismatch",
  revoked: "Device revoked",
  error: "Error",
};

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`Missing UI element #${id}`);
  return found as T;
}

const statusDot = element<HTMLSpanElement>("status-dot");
const statusLabel = element<HTMLDivElement>("status-label");
const documentLine = element<HTMLDivElement>("document-line");
const banner = element<HTMLElement>("banner");
const bannerText = element<HTMLParagraphElement>("banner-text");
const serverUrlInput = element<HTMLInputElement>("server-url");
const pairCodeInput = element<HTMLInputElement>("pair-code");
const pairingFields = element<HTMLDivElement>("pairing-fields");
const pairButton = element<HTMLButtonElement>("pair");
const retryButton = element<HTMLButtonElement>("retry");
const disconnectButton = element<HTMLButtonElement>("disconnect");
const forgetButton = element<HTMLButtonElement>("forget");
const clearSessionButton = element<HTMLButtonElement>("clear-session");
const serverMeta = element<HTMLParagraphElement>("server-meta");
const currentPage = element<HTMLSpanElement>("current-page");
const selectionCount = element<HTMLSpanElement>("selection-count");
const selectionNames = element<HTMLUListElement>("selection-names");
const lastRequest = element<HTMLSpanElement>("last-request");
const activeJob = element<HTMLSpanElement>("active-job");
const progressCompleted = element<HTMLSpanElement>("progress-completed");
const progressFailed = element<HTMLSpanElement>("progress-failed");
const progressCancelled = element<HTMLSpanElement>("progress-cancelled");
const cancelButton = element<HTMLButtonElement>("cancel");
const copyDiagnosticsButton = element<HTMLButtonElement>("copy-diagnostics");
const copyStatus = element<HTMLSpanElement>("copy-status");
const diagnosticsArea = element<HTMLTextAreaElement>("diagnostics");
const pluginVersion = element<HTMLSpanElement>("plugin-version");
const serverVersion = element<HTMLSpanElement>("server-version");
const protocolLine = element<HTMLSpanElement>("protocol-line");

let currentState: UiState | undefined;
let serverUrlDirty = false;
let localMessage: string | undefined;

function send(message: UiMessage): void {
  const parsed = UiMessageSchema.safeParse(message);
  if (!parsed.success) {
    localMessage = "The UI refused to send a malformed message.";
    render();
    return;
  }
  parent.postMessage({ pluginMessage: parsed.data }, "*");
}

function setText(target: HTMLElement, value: string): void {
  if (target.textContent !== value) target.textContent = value;
}

function describeTime(value: string): string {
  try {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleTimeString();
  } catch {
    return value;
  }
}

function render(): void {
  const state = currentState;
  if (state === undefined) return;

  setText(statusLabel, STATUS_LABELS[state.connectionStatus]);
  statusDot.dataset.status = state.connectionStatus;
  setText(
    documentLine,
    state.documentName.length > 0
      ? `${state.documentName} · ${state.pageCount} page${state.pageCount === 1 ? "" : "s"}`
      : "No document",
  );
  setText(pluginVersion, `v${state.pluginVersion}`);

  if (!serverUrlDirty || document.activeElement !== serverUrlInput) {
    if (serverUrlInput.value !== state.serverUrl) serverUrlInput.value = state.serverUrl;
    if (document.activeElement !== serverUrlInput) serverUrlDirty = false;
  }

  setText(
    serverMeta,
    state.hasDeviceToken
      ? `Paired device stored locally.${state.reconnectAttempt > 0 ? ` Reconnect attempt ${state.reconnectAttempt}.` : ""}`
      : "No paired device. Run `figbridge connect` to get a pairing code.",
  );

  setText(currentPage, state.currentPageName.length > 0 ? state.currentPageName : "—");
  setText(selectionCount, `${state.selectionCount} node${state.selectionCount === 1 ? "" : "s"}`);

  selectionNames.replaceChildren();
  for (const name of state.selectionNames) {
    const item = document.createElement("li");
    item.textContent = name;
    selectionNames.appendChild(item);
  }

  if (state.lastRequest === undefined) {
    setText(lastRequest, "—");
  } else {
    const request = state.lastRequest;
    const details = request.message === undefined ? "" : ` — ${request.message}`;
    setText(
      lastRequest,
      `${request.ok ? "OK" : "Issue"} · ${request.label} · ${describeTime(request.at)}${details}`,
    );
  }

  setText(
    activeJob,
    state.activeJob === undefined ? "Idle" : `${state.activeJob.label} (${state.activeJob.type})`,
  );
  setText(progressCompleted, String(state.progress.completed));
  setText(progressFailed, String(state.progress.failed));
  setText(progressCancelled, String(state.progress.cancelled));

  pairButton.disabled = !state.canPair;
  retryButton.disabled =
    !state.hasDeviceToken ||
    state.connectionStatus === "connecting" ||
    state.connectionStatus === "online";
  pairingFields.classList.toggle("hidden", state.connectionStatus === "online");
  disconnectButton.disabled = !state.hasDeviceToken && state.connectionStatus !== "online";
  forgetButton.disabled = !state.hasDeviceToken && state.connectionStatus !== "online";
  clearSessionButton.disabled = !state.hasDeviceToken && state.connectionStatus !== "online";
  cancelButton.disabled = !state.canCancel;

  setText(serverVersion, state.serverVersion.length > 0 ? `server ${state.serverVersion}` : "");
  setText(
    protocolLine,
    state.serverProtocolVersion === undefined
      ? `protocol ${state.protocolVersion}`
      : `protocol ${state.protocolVersion} · server ${state.serverProtocolVersion}`,
  );

  const messages: string[] = [];
  if (localMessage !== undefined) messages.push(localMessage);
  if (state.connectionStatus === "protocol_mismatch") {
    messages.push(
      `Update FigBridge: this plugin speaks protocol ${state.protocolVersion} but the server speaks protocol ${state.serverProtocolVersion ?? "unknown"}.`,
    );
  }
  if (state.protocolMessage !== undefined) messages.push(state.protocolMessage);
  if (state.errorMessage !== undefined) messages.push(state.errorMessage);
  if (state.hint !== undefined) messages.push(state.hint);
  const joined = messages.join(" ");
  if (
    state.connectionStatus === "server_unreachable" &&
    !/figbridge (start|connect)/i.test(joined)
  ) {
    messages.push("Start the bridge with `figbridge start`, then pair with `figbridge connect`.");
  }

  if (messages.length === 0) {
    banner.classList.add("hidden");
    setText(bannerText, "");
  } else {
    banner.classList.remove("hidden");
    setText(bannerText, messages.join(" "));
  }
}

function setCopyStatus(message: string): void {
  setText(copyStatus, message);
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator.clipboard?.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the selection fallback.
  }
  try {
    diagnosticsArea.focus();
    diagnosticsArea.select();
    return document.execCommand("copy");
  } catch {
    return false;
  }
}

pairButton.addEventListener("click", () => {
  const code = pairCodeInput.value.trim();
  if (code.length < 4) {
    localMessage = "Enter the pairing code shown by `figbridge connect`.";
    render();
    return;
  }
  localMessage = undefined;
  send({ type: "pair", serverUrl: serverUrlInput.value, code });
});

retryButton.addEventListener("click", () => {
  localMessage = undefined;
  send({ type: "retry" });
});

disconnectButton.addEventListener("click", () => {
  localMessage = undefined;
  send({ type: "disconnect" });
});

forgetButton.addEventListener("click", () => {
  localMessage = undefined;
  send({ type: "forget" });
});

clearSessionButton.addEventListener("click", () => {
  localMessage = undefined;
  send({ type: "forget" });
});

cancelButton.addEventListener("click", () => {
  send({ type: "cancel" });
});

copyDiagnosticsButton.addEventListener("click", () => {
  send({ type: "copyDiagnostics" });
});

serverUrlInput.addEventListener("input", () => {
  serverUrlDirty = true;
});

for (const input of [serverUrlInput, pairCodeInput]) {
  input.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      pairButton.click();
    }
  });
}

window.addEventListener("message", (event: MessageEvent) => {
  const candidate: unknown = (event as MessageEvent<unknown>).data;
  if (typeof candidate !== "object" || candidate === null) return;
  const payload = (candidate as { pluginMessage?: unknown }).pluginMessage;
  const message = parseMainMessage(payload);
  if (message === null) return;

  if (message.type === "state") {
    currentState = message.state;
    if (message.state.connectionStatus === "online") {
      serverUrlDirty = false;
      localMessage = undefined;
    }
    render();
    return;
  }

  diagnosticsArea.value = message.text;
  setCopyStatus("Copying…");
  void copyText(message.text).then((copied) => {
    setCopyStatus(copied ? "Copied to clipboard." : "Select the text and copy manually.");
  });
});

// The main sandbox re-sends state after the iframe loads; render a placeholder
// immediately so the panel never looks broken.
statusLabel.textContent = "Starting…";
render();
