/**
 * Strict IPC contract between the plugin main sandbox and its iframe UI.
 * Both directions are validated; neither side trusts raw messages.
 */

import { z } from "zod";

export const CONNECTION_STATUSES = [
  "starting",
  "pairing_required",
  "connecting",
  "online",
  "reconnecting",
  "server_unreachable",
  "protocol_mismatch",
  "revoked",
  "error",
] as const;

export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export const LastRequestSchema = z
  .object({
    at: z.string().min(1).max(64),
    label: z.string().min(1).max(200),
    ok: z.boolean(),
    jobType: z.string().min(1).max(64).optional(),
    nodeId: z.string().min(1).max(128).optional(),
    message: z.string().max(2_000).optional(),
  })
  .strict();

export const ActiveJobSchema = z
  .object({
    jobId: z.string().min(1).max(128),
    type: z.string().min(1).max(64),
    nodeId: z.string().min(1).max(128).optional(),
    label: z.string().min(1).max(200),
    startedAt: z.string().min(1).max(64),
  })
  .strict();

export const UiProgressSchema = z
  .object({
    completed: z.number().int().min(0),
    failed: z.number().int().min(0),
    cancelled: z.number().int().min(0),
  })
  .strict();

export const UiStateSchema = z
  .object({
    connectionStatus: z.enum(CONNECTION_STATUSES),
    serverUrl: z.string().max(300),
    pluginVersion: z.string().min(1).max(64),
    protocolVersion: z.number().int().min(0),
    serverVersion: z.string().min(0).max(64),
    serverProtocolVersion: z.number().int().min(0).optional(),
    documentName: z.string().max(1_000),
    pageCount: z.number().int().min(0),
    currentPageId: z.string().max(128),
    currentPageName: z.string().max(500),
    hasDeviceToken: z.boolean(),
    selectionCount: z.number().int().min(0),
    selectionNames: z.array(z.string().max(200)).max(12),
    lastRequest: LastRequestSchema.optional(),
    activeJob: ActiveJobSchema.optional(),
    progress: UiProgressSchema,
    canCancel: z.boolean(),
    canPair: z.boolean(),
    reconnectAttempt: z.number().int().min(0),
    hint: z.string().max(2_000).optional(),
    errorMessage: z.string().max(2_000).optional(),
    protocolMessage: z.string().max(2_000).optional(),
  })
  .strict();

export type UiState = z.infer<typeof UiStateSchema>;
export type LastRequest = z.infer<typeof LastRequestSchema>;
export type ActiveJob = z.infer<typeof ActiveJobSchema>;

export const UiMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("pair"),
      serverUrl: z.string().min(1).max(300),
      code: z.string().min(4).max(64),
      deviceName: z.string().min(1).max(200).optional(),
    })
    .strict(),
  z.object({ type: z.literal("connect") }).strict(),
  z.object({ type: z.literal("disconnect") }).strict(),
  z.object({ type: z.literal("forget") }).strict(),
  z.object({ type: z.literal("cancel"), jobId: z.string().min(1).max(128).optional() }).strict(),
  z.object({ type: z.literal("retry") }).strict(),
  z.object({ type: z.literal("copyDiagnostics") }).strict(),
]);

export type UiMessage = z.infer<typeof UiMessageSchema>;

export const MainMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("state"), state: UiStateSchema }).strict(),
  z.object({ type: z.literal("diagnostics"), text: z.string().max(8_000) }).strict(),
]);

export type MainMessage = z.infer<typeof MainMessageSchema>;

export function parseUiMessage(value: unknown): UiMessage | null {
  const result = UiMessageSchema.safeParse(value);
  return result.success ? result.data : null;
}

export function parseMainMessage(value: unknown): MainMessage | null {
  const result = MainMessageSchema.safeParse(value);
  return result.success ? result.data : null;
}
