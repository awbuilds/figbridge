/**
 * Plugin main sandbox entry point.
 *
 * The main sandbox owns all networking and every Figma read. The UI is a
 * render-only iframe that receives validated state and sends a small, strict
 * message union.
 */

import { z } from "zod";

// Figma's plugin sandbox/iframe CSP does not allow dynamic code generation.
z.config({ jitless: true });

import { BridgeApi } from "./http/client";
import { figmaEnv } from "./env";
import { DeviceStore } from "./session/storage";
import { BridgeController } from "./connection/controller";
import { UI_HEIGHT, UI_WIDTH } from "./constants";
import { MainMessageSchema, type MainMessage } from "./protocol/ui";
import { logError } from "./log";

function sendToUi(message: MainMessage): void {
  const parsed = MainMessageSchema.safeParse(message);
  if (!parsed.success) {
    logError("ui message", "Refused to send an invalid message to the plugin UI.");
    return;
  }
  try {
    figma.ui.postMessage(parsed.data);
  } catch (error) {
    logError("ui message", error);
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function safely(label: string, action: () => void): () => void {
  return () => {
    try {
      action();
    } catch (error) {
      logError(label, error);
    }
  };
}

function startPlugin(): void {
  figma.skipInvisibleInstanceChildren = true;

  const controller = new BridgeController({
    env: figmaEnv,
    store: new DeviceStore(figma.clientStorage),
    apiFactory: (serverUrl: string) => new BridgeApi(serverUrl),
    onState: (state) => sendToUi({ type: "state", state }),
    onDiagnostics: (text) => sendToUi({ type: "diagnostics", text }),
  });

  figma.showUI(__html__, {
    width: UI_WIDTH,
    height: UI_HEIGHT,
    themeColors: true,
  });

  figma.ui.onmessage = (raw: unknown): void => {
    void controller
      .handleUiMessage(raw)
      .catch((error: unknown) => logError("ui message", error))
      .finally(() => controller.refreshState());
  };

  figma.on(
    "selectionchange",
    safely("selectionchange", () => controller.handleSurfaceChange()),
  );
  figma.on(
    "currentpagechange",
    safely("currentpagechange", () => controller.handleSurfaceChange()),
  );
  figma.on(
    "close",
    safely("close", () => controller.stop()),
  );

  void controller.start().catch((error: unknown) => logError("startup", error));

  // Messages posted before the iframe is ready are dropped; re-send when it is.
  setTimeout(
    safely("refresh state", () => controller.refreshState()),
    300,
  );
  setTimeout(
    safely("refresh state", () => controller.refreshState()),
    1_200,
  );
}

try {
  startPlugin();
} catch (error) {
  logError("startup", error);
  try {
    figma.notify(`FigBridge could not start: ${describeError(error)}`, {
      error: true,
      timeout: 10_000,
    });
  } catch {
    // Notification is best effort; the plugin still has to close safely.
  }
  try {
    figma.closePlugin("FigBridge could not start.");
  } catch {
    // The plugin is already closing.
  }
}
