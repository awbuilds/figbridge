import { z } from "zod";
import {
  ARTIFACT_KINDS,
  ARTIFACT_ID_PATTERN,
  DEVICE_ID_PATTERN,
  DOCUMENT_ID_PATTERN,
  EXPORT_FORMATS,
  EXPORT_ITEM_STATUSES,
  EXPORT_STATUSES,
  JOB_ID_PATTERN,
  JOB_TYPES,
  MAX_EXPORT_FORMATS_PER_ITEM,
  MAX_EXPORT_ITEMS,
  MAX_JPG_QUALITY,
  MAX_PNG_SCALE,
  MAX_POLL_TIMEOUT_MS,
  MAX_QUEUE_SIZE,
  MIN_JPG_QUALITY,
  MIN_PNG_SCALE,
  NODE_ID_PATTERN,
  PROTOCOL_VERSION,
  SESSION_ID_PATTERN,
  SESSION_STATES,
  CACHE_SCHEMA_VERSION,
  MANIFEST_SCHEMA_VERSION,
  SUPPLEMENT_SCHEMA_VERSION,
} from "./constants.js";
import { ERROR_CODES } from "./errors.js";

export const NodeIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(NODE_ID_PATTERN, "Invalid Figma node id.");
export const DocumentIdSchema = z.string().regex(DOCUMENT_ID_PATTERN, "Invalid local document id.");
export const SessionIdSchema = z.string().regex(SESSION_ID_PATTERN, "Invalid session id.");
export const DeviceIdSchema = z.string().regex(DEVICE_ID_PATTERN, "Invalid device id.");
export const JobIdSchema = z.string().regex(JOB_ID_PATTERN, "Invalid job id.");
export const ArtifactIdSchema = z.string().regex(ARTIFACT_ID_PATTERN, "Invalid artifact id.");
export const TokenSchema = z.string().min(20).max(512);
export const IsoTimestampSchema = z.string().min(1).max(64);
export const MimeTypeSchema = z.string().min(3).max(128);
export const Sha256Schema = z
  .string()
  .regex(/^[a-f0-9]{64}$/, "Expected a lowercase SHA-256 hex digest.");

export const ExportFormatSchema = z.enum(EXPORT_FORMATS);
export const ExportStatusSchema = z.enum(EXPORT_STATUSES);
export const ExportItemStatusSchema = z.enum(EXPORT_ITEM_STATUSES);
export const ArtifactKindSchema = z.enum(ARTIFACT_KINDS);
export const JobTypeSchema = z.enum(JOB_TYPES);
export const SessionStateSchema = z.enum(SESSION_STATES);

export const PageRefSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(500),
    index: z.number().int().min(0),
    isCurrent: z.boolean().optional(),
  })
  .strict();

export const NodeRefSchema = z
  .object({
    id: NodeIdSchema,
    name: z.string().max(1000),
    type: z.string().min(1).max(64),
    width: z.number().finite().optional(),
    height: z.number().finite().optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    visible: z.boolean().optional(),
  })
  .strict();

export const PluginDocumentDescriptorSchema = z
  .object({
    localId: DocumentIdSchema,
    name: z.string().min(1).max(1000),
    fileKey: z.string().min(1).max(256).optional(),
    pageCount: z.number().int().min(0).max(10_000),
    pages: z.array(PageRefSchema).max(10_000),
    currentPageId: z.string().min(1).max(128),
    currentPageName: z.string().min(1).max(500),
  })
  .strict();

export const PairRequestSchema = z
  .object({
    code: z.string().min(4).max(64),
    protocolVersion: z.number().int().min(0).max(1000),
    pluginVersion: z.string().min(1).max(64),
    deviceName: z.string().min(1).max(200).optional(),
    document: PluginDocumentDescriptorSchema,
  })
  .strict();

export const ConnectRequestSchema = z
  .object({
    deviceToken: TokenSchema,
    protocolVersion: z.number().int().min(0).max(1000),
    pluginVersion: z.string().min(1).max(64),
    document: PluginDocumentDescriptorSchema,
  })
  .strict();

export const HeartbeatRequestSchema = z
  .object({
    sessionId: SessionIdSchema,
  })
  .strict();

export const BridgeErrorPayloadSchema = z
  .object({
    code: z.enum(ERROR_CODES),
    message: z.string().min(1).max(4000),
    details: z.record(z.string(), z.unknown()).optional(),
    requestId: z.string().min(1).max(128).optional(),
    retryable: z.boolean().optional(),
  })
  .strict();

export const ArtifactDeclarationSchema = z
  .object({
    id: ArtifactIdSchema,
    name: z.string().min(1).max(255),
    kind: ArtifactKindSchema,
    mime: MimeTypeSchema,
    size: z.number().int().min(0),
    sha256: Sha256Schema.optional(),
  })
  .strict();

export const JobResultMessageSchema = z
  .object({
    jobId: JobIdSchema,
    status: z.enum(["ok", "error", "cancelled"]),
    payload: z.unknown().optional(),
    error: BridgeErrorPayloadSchema.optional(),
    artifacts: z.array(ArtifactDeclarationSchema).max(100).optional(),
  })
  .strict();

export const ExportOptionsSchema = z
  .object({
    pngScale: z.number().finite().min(MIN_PNG_SCALE).max(MAX_PNG_SCALE).optional(),
    jpgQuality: z.number().int().min(MIN_JPG_QUALITY).max(MAX_JPG_QUALITY).optional(),
    svgOutlineText: z.boolean().optional(),
    assetStrategy: z.enum(["images", "icons", "all"]).optional(),
    includeSupplement: z.boolean().optional(),
    includeStyles: z.boolean().optional(),
    includeVariables: z.boolean().optional(),
    includePrototype: z.boolean().optional(),
    includeJson: z.boolean().optional(),
  })
  .strict();

export const ExportItemSpecSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
      .optional(),
    nodeId: NodeIdSchema,
    name: z.string().min(1).max(1000).optional(),
    pageId: z.string().min(1).max(128).optional(),
    pageName: z.string().min(1).max(500).optional(),
    formats: z.array(ExportFormatSchema).min(1).max(MAX_EXPORT_FORMATS_PER_ITEM),
    options: ExportOptionsSchema.optional(),
  })
  .strict();

export const CreateExportRequestSchema = z
  .object({
    sessionId: SessionIdSchema.optional(),
    documentId: DocumentIdSchema.optional(),
    items: z.array(ExportItemSpecSchema).min(1).max(MAX_EXPORT_ITEMS),
    reuseFingerprints: z.record(z.string(), Sha256Schema).optional(),
    options: z
      .object({
        continueOnError: z.boolean().optional(),
        timeoutMs: z.number().int().min(1000).max(120_000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const ExportProfileCategorySchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9][a-z0-9-]*$/),
    label: z.string().min(1).max(200).optional(),
    page: z.string().min(1).max(500).optional(),
    include: z.array(z.string().min(1).max(500)).optional(),
    exclude: z.array(z.string().min(1).max(500)).optional(),
    device: z.string().min(1).max(100).optional(),
    theme: z.string().min(1).max(100).optional(),
    formats: z.array(ExportFormatSchema).min(1).optional(),
    pngScale: z.number().finite().min(MIN_PNG_SCALE).max(MAX_PNG_SCALE).optional(),
    output: z.string().min(1).max(255).optional(),
  })
  .strict();

export const ExportProfileSchema = z
  .object({
    schemaVersion: z.literal(1),
    name: z.string().min(1).max(100),
    description: z.string().max(2000).optional(),
    documentNameHint: z.string().min(1).max(500).optional(),
    categories: z.array(ExportProfileCategorySchema).min(1),
    exclude: z
      .object({
        namePatterns: z.array(z.string().min(1).max(500)).optional(),
        nodeTypes: z.array(z.string().min(1).max(64)).optional(),
        pages: z.array(z.string().min(1).max(500)).optional(),
      })
      .strict()
      .optional(),
    expected: z.record(z.string(), z.number().int().min(0)).optional(),
    defaults: ExportOptionsSchema.optional(),
    output: z
      .object({
        root: z.string().min(1).max(255).optional(),
        screenDir: z.string().min(1).max(255).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const PairingCodeCreateSchema = z
  .object({
    label: z.string().min(1).max(200).optional(),
  })
  .strict();

export const CacheClearRequestSchema = z
  .object({
    documentId: DocumentIdSchema.optional(),
    all: z.boolean().optional(),
    olderThanDays: z.number().int().min(0).max(3650).optional(),
  })
  .strict();

export const ServerLimitsSchema = z
  .object({
    pollTimeoutMs: z.number().int().min(1000).max(MAX_POLL_TIMEOUT_MS),
    jobTimeoutMs: z.number().int().min(1000).max(120_000),
    maxArtifactBytes: z.number().int().min(1024),
    maxQueueSize: z.number().int().min(1).max(MAX_QUEUE_SIZE),
  })
  .strict();

export const LocalDocumentIdSchema = z.string().regex(/^doc_[a-z0-9]{8,64}$/);

export const CacheArtifactSchema = z
  .object({
    sha256: Sha256Schema,
    size: z.number().int().min(0),
    mime: z.string().min(1).max(128),
    kind: ArtifactKindSchema,
    name: z.string().max(255).optional(),
    createdAt: IsoTimestampSchema,
  })
  .strict();

export const CacheEntrySchema = z
  .object({
    id: z.string().min(1).max(128),
    nodeId: NodeIdSchema,
    nodeName: z.string().max(1000).optional(),
    pageId: z.string().max(128).optional(),
    format: z.string().min(1).max(64),
    settingsKey: z.string().min(1).max(512),
    fingerprint: Sha256Schema.optional(),
    artifactSha256: Sha256Schema,
    createdAt: IsoTimestampSchema,
  })
  .strict();

export const CacheDocumentIndexSchema = z
  .object({
    schemaVersion: z.literal(CACHE_SCHEMA_VERSION),
    documentId: LocalDocumentIdSchema,
    documentName: z.string().min(1).max(1000),
    updatedAt: IsoTimestampSchema,
    artifacts: z.record(Sha256Schema, CacheArtifactSchema),
    entries: z.array(CacheEntrySchema),
  })
  .strict();

export const ManifestFileSchema = z
  .object({
    path: z.string().min(1).max(2000),
    kind: z.string().min(1).max(64),
    sha256: Sha256Schema,
    size: z.number().int().min(0),
    mime: z.string().min(1).max(128).optional(),
  })
  .strict();

export const DesignManifestSchema = z
  .object({
    schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
    generator: z.string().min(1).max(100),
    version: z.string().min(1).max(64),
    exportedAt: IsoTimestampSchema,
    document: z
      .object({
        localId: LocalDocumentIdSchema,
        name: z.string().min(1).max(1000),
      })
      .strict(),
    profile: z.string().max(100).optional(),
    outputRoot: z.string().min(1).max(2000),
    counts: z
      .object({
        total: z.number().int().min(0),
        complete: z.number().int().min(0),
        partial: z.number().int().min(0),
        failed: z.number().int().min(0),
        skipped: z.number().int().min(0).optional(),
      })
      .strict(),
    items: z.array(
      z
        .object({
          id: z.string(),
          nodeId: NodeIdSchema,
          name: z.string(),
          pageId: z.string(),
          pageName: z.string(),
          category: z.string().optional(),
          index: z.number().int().min(0),
          dir: z.string(),
          fingerprint: Sha256Schema,
          status: z.enum(["complete", "partial", "failed"]),
          files: z.array(ManifestFileSchema),
          error: BridgeErrorPayloadSchema.optional(),
        })
        .strict(),
    ),
    failures: z.array(
      z
        .object({
          nodeId: NodeIdSchema,
          name: z.string().optional(),
          error: BridgeErrorPayloadSchema,
        })
        .strict(),
    ),
    warnings: z.array(z.string().max(2000)),
  })
  .strict();

export const NodeSupplementSchema = z
  .object({
    schemaVersion: z.literal(SUPPLEMENT_SCHEMA_VERSION),
    nodeId: NodeIdSchema,
    pageId: z.string().max(128).optional(),
  })
  .passthrough();

export const ProtocolVersionSchema = z.literal(PROTOCOL_VERSION);

export type PairRequestInput = z.infer<typeof PairRequestSchema>;
export type ConnectRequestInput = z.infer<typeof ConnectRequestSchema>;
export type CreateExportRequestInput = z.infer<typeof CreateExportRequestSchema>;
export type ExportItemSpecInput = z.infer<typeof ExportItemSpecSchema>;
export type JobResultMessageInput = z.infer<typeof JobResultMessageSchema>;
export type ExportProfileInput = z.infer<typeof ExportProfileSchema>;
