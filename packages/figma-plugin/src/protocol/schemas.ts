/**
 * Wire schemas owned by the plugin.
 *
 * `@figbridge/shared` is the frozen contract and is never modified here. These
 * schemas validate the parts of the wire that shared does not model (job
 * payloads, pair/connect responses, stored device data) and are checked against
 * the shared TypeScript types at compile time with `Contract` assertions.
 */

import { z } from "zod";
import {
  BridgeErrorPayloadSchema,
  DeviceIdSchema,
  DocumentIdSchema,
  IsoTimestampSchema,
  JobIdSchema,
  SessionIdSchema,
  TokenSchema,
} from "@figbridge/shared";
import type { ConnectResponse, Job, PairResponse, ServerLimits } from "@figbridge/shared";

export type Contract<T extends true> = T;

const RasterFormatSchema = z.enum(["png", "jpg", "svg", "pdf"]);

const JobBaseShape = {
  id: JobIdSchema,
  sessionId: SessionIdSchema,
  documentId: DocumentIdSchema,
  createdAt: IsoTimestampSchema,
  deadlineAt: IsoTimestampSchema,
  attempt: z.number().int().min(0).max(1000),
};

export const JobSchema = z.discriminatedUnion("type", [
  z.object({ ...JobBaseShape, type: z.literal("document.info") }).strict(),
  z.object({ ...JobBaseShape, type: z.literal("pages.list") }).strict(),
  z
    .object({
      ...JobBaseShape,
      type: z.literal("page.screens"),
      pageId: z.string().min(1).max(128),
      includeComponents: z.boolean().optional(),
    })
    .strict(),
  z.object({ ...JobBaseShape, type: z.literal("selection.get") }).strict(),
  z
    .object({
      ...JobBaseShape,
      type: z.literal("node.get"),
      nodeId: z.string().min(1).max(128),
    })
    .strict(),
  z
    .object({
      ...JobBaseShape,
      type: z.literal("node.children"),
      nodeId: z.string().min(1).max(128),
      depth: z.number().int().min(1).max(4).optional(),
    })
    .strict(),
  z
    .object({
      ...JobBaseShape,
      type: z.literal("node.design"),
      nodeId: z.string().min(1).max(128),
      includeSupplement: z.boolean().optional(),
      includeStyles: z.boolean().optional(),
      includeVariables: z.boolean().optional(),
      includePrototype: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      ...JobBaseShape,
      type: z.literal("node.export"),
      nodeId: z.string().min(1).max(128),
      format: RasterFormatSchema,
      scale: z.number().finite().min(0.1).max(4).optional(),
      quality: z.number().int().min(1).max(100).optional(),
      svgOutlineText: z.boolean().optional(),
      contentsOnly: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      ...JobBaseShape,
      type: z.literal("node.assets"),
      nodeId: z.string().min(1).max(128),
      strategy: z.enum(["images", "icons", "all"]),
      maxAssets: z.number().int().min(1).max(500).optional(),
      maxBytes: z
        .number()
        .int()
        .min(1)
        .max(64 * 1024 * 1024)
        .optional(),
    })
    .strict(),
  z.object({ ...JobBaseShape, type: z.literal("variables.list") }).strict(),
  z.object({ ...JobBaseShape, type: z.literal("styles.list") }).strict(),
  z
    .object({
      ...JobBaseShape,
      type: z.literal("components.list"),
      pageId: z.string().min(1).max(128).optional(),
    })
    .strict(),
  z
    .object({
      ...JobBaseShape,
      type: z.literal("prototype.list"),
      pageId: z.string().min(1).max(128).optional(),
    })
    .strict(),
]);

/** Compile-time guarantee that the plugin accepts exactly the shared Job union. */
export type JobContract = Contract<
  z.infer<typeof JobSchema> extends Job
    ? Job extends z.infer<typeof JobSchema>
      ? true
      : false
    : false
>;

export const SessionCredentialsSchema = z
  .object({
    sessionId: SessionIdSchema,
    sessionToken: TokenSchema,
  })
  .strict();

export const ServerLimitsSchema: z.ZodType<ServerLimits> = z
  .object({
    pollTimeoutMs: z.number().int().min(1_000).max(30_000),
    jobTimeoutMs: z.number().int().min(1_000).max(120_000),
    maxArtifactBytes: z.number().int().min(1_024),
    maxQueueSize: z.number().int().min(1).max(256),
  })
  .strict();

export const PairResponseSchema: z.ZodType<PairResponse> = z
  .object({
    protocolVersion: z.number().int().min(0).max(1_000),
    serverVersion: z.string().min(1).max(64),
    deviceId: DeviceIdSchema,
    deviceToken: TokenSchema,
    session: SessionCredentialsSchema,
    limits: ServerLimitsSchema,
  })
  .strict();

export const ConnectResponseSchema: z.ZodType<ConnectResponse> = z
  .object({
    protocolVersion: z.number().int().min(0).max(1_000),
    serverVersion: z.string().min(1).max(64),
    session: SessionCredentialsSchema,
    limits: ServerLimitsSchema,
  })
  .strict();

export const ErrorEnvelopeSchema = z
  .object({
    ok: z.literal(false),
    error: BridgeErrorPayloadSchema,
  })
  .strict();

export const HeartbeatResponseSchema = z
  .object({
    ok: z.literal(true),
    serverTime: IsoTimestampSchema,
  })
  .strict();

/**
 * Persisted in `figma.clientStorage` under `DEVICE_STORAGE_KEY`.
 * The session token is deliberately absent: it lives in memory only.
 */
export const StoredDeviceSchema = z
  .object({
    serverUrl: z.string().min(1).max(300),
    deviceToken: TokenSchema,
    deviceId: DeviceIdSchema.optional(),
    pairedAt: IsoTimestampSchema,
    pluginVersion: z.string().min(1).max(64),
  })
  .strict();

export type StoredDevice = z.infer<typeof StoredDeviceSchema>;
