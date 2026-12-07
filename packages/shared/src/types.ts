import type {
  ARTIFACT_KINDS,
  EXPORT_FORMATS,
  EXPORT_ITEM_STATUSES,
  EXPORT_STATUSES,
  JOB_TYPES,
  SESSION_STATES,
} from "./constants.js";
import type { BridgeErrorPayload } from "./errors.js";

export type IsoTimestamp = string;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export type RasterFormat = "png" | "jpg" | "svg" | "pdf";
export type ExportStatus = (typeof EXPORT_STATUSES)[number];
export type ExportItemStatus = (typeof EXPORT_ITEM_STATUSES)[number];
export type JobType = (typeof JOB_TYPES)[number];
export type SessionState = (typeof SESSION_STATES)[number];

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export interface PaintInfo {
  type: string;
  visible?: boolean;
  opacity?: number;
  color?: RgbaColor;
  gradientStops?: Array<{ position: number; color: RgbaColor }>;
  gradientHandlePositions?: Array<{ x: number; y: number }>;
  imageHash?: string;
  imageRef?: string;
  scaleMode?: string;
  blendMode?: string;
  styleId?: string;
  variableId?: string;
}

export interface EffectInfo {
  type: string;
  visible?: boolean;
  radius?: number;
  spread?: number;
  offset?: { x: number; y: number };
  color?: RgbaColor;
  blendMode?: string;
  styleId?: string;
}

export interface PaddingInfo {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PageRef {
  id: string;
  name: string;
  index: number;
  isCurrent?: boolean;
}

export interface NodeRef {
  id: string;
  name: string;
  type: string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  visible?: boolean;
}

export interface NodeSummary extends NodeRef {
  pageId?: string;
  pageName?: string;
  parentId?: string;
  opacity?: number;
  rotation?: number;
  layoutMode?: string;
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  primaryAxisSizingMode?: string;
  counterAxisSizingMode?: string;
  itemSpacing?: number;
  padding?: PaddingInfo;
  fills?: PaintInfo[];
  strokes?: PaintInfo[];
  strokeWeight?: number;
  cornerRadius?: number | number[];
  clipsContent?: boolean;
  characters?: string;
  childrenCount?: number;
  descendantCount?: number;
  isComponent?: boolean;
  isComponentSet?: boolean;
  isInstance?: boolean;
  componentId?: string;
  componentSetId?: string;
  effects?: EffectInfo[];
}

export interface PluginDocumentDescriptor {
  localId: string;
  name: string;
  fileKey?: string;
  pageCount: number;
  pages: PageRef[];
  currentPageId: string;
  currentPageName: string;
}

export interface FigmaDocumentInfo extends PluginDocumentDescriptor {
  editorType: string;
  selection: NodeRef[];
  pluginVersion: string;
  figmaVersion?: string;
}

export interface ScreenInfo {
  id: string;
  name: string;
  type: string;
  pageId: string;
  pageName: string;
  width: number;
  height: number;
  x: number;
  y: number;
  parentId?: string;
  path: string[];
  sectionId?: string;
  componentId?: string;
  isComponent?: boolean;
  isInstance?: boolean;
  childCount?: number;
  descendantCount?: number;
}

export interface SectionInfo extends NodeRef {
  pageId: string;
  pageName: string;
  path: string[];
}

export interface PageInventory {
  pageId: string;
  pageName: string;
  index: number;
  screens: ScreenInfo[];
  sections: SectionInfo[];
  componentCount: number;
  scannedAt: IsoTimestamp;
  source: "live" | "cache";
}

export interface DocumentInventory {
  documentId: string;
  documentName: string;
  pageCount: number;
  pages: PageInventory[];
  scannedAt: IsoTimestamp;
  source: "live" | "cache";
}

export type VariableResolvedType = "BOOLEAN" | "FLOAT" | "STRING" | "COLOR";

export interface VariableAlias {
  type: "VARIABLE_ALIAS";
  id: string;
}

export type VariableValue =
  boolean | number | string | RgbaColor | VariableAlias | Record<string, unknown>;

export interface VariableModeInfo {
  modeId: string;
  name: string;
}

export interface VariableCollectionInfo {
  id: string;
  name: string;
  modes: VariableModeInfo[];
  defaultModeId: string;
  remote?: boolean;
  hiddenFromPublishing?: boolean;
  variableCount?: number;
}

export interface VariableInfo {
  id: string;
  name: string;
  collectionId: string;
  resolvedType: VariableResolvedType;
  valuesByMode: Record<string, VariableValue>;
  description?: string;
  remote?: boolean;
  scopes?: string[];
  codeSyntax?: Record<string, string>;
}

export interface FontNameInfo {
  family: string;
  style: string;
}

export interface StyleInfo {
  id: string;
  key?: string;
  name: string;
  styleType: "PAINT" | "TEXT" | "EFFECT" | "GRID";
  description?: string;
  remote?: boolean;
  paints?: PaintInfo[];
  fontName?: FontNameInfo;
  fontSize?: number;
  fontWeight?: number;
  lineHeight?: { unit: string; value: number };
  letterSpacing?: { unit: string; value: number };
  paragraphSpacing?: number;
  textCase?: string;
  effects?: EffectInfo[];
  layoutGrids?: unknown[];
}

export interface ComponentPropertyDefinitionInfo {
  name: string;
  type: string;
  defaultValue?: unknown;
  variantOptions?: string[];
}

export interface ComponentInfo {
  id: string;
  name: string;
  type: "COMPONENT" | "COMPONENT_SET";
  pageId: string;
  pageName: string;
  width: number;
  height: number;
  description?: string;
  key?: string;
  remote?: boolean;
  componentSetId?: string;
  variantProperties?: Record<string, string>;
  componentPropertyDefinitions?: Record<string, ComponentPropertyDefinitionInfo>;
  children?: Array<{ id: string; name: string; type: string }>;
}

export interface PrototypeFlow {
  id: string;
  name: string;
  startingNodeId: string;
  startingNodeName?: string;
  pageId: string;
}

export interface PrototypeAction {
  type: string;
  destinationId?: string;
  destinationName?: string;
  url?: string;
  navigation?: string;
  transition?: Record<string, unknown>;
}

export interface PrototypeReaction {
  nodeId: string;
  nodeName: string;
  pageId: string;
  trigger: Record<string, unknown>;
  actions: PrototypeAction[];
}

export interface PrototypeInfo {
  flows: PrototypeFlow[];
  reactions: PrototypeReaction[];
  unsupported?: string[];
}

export interface StyleBindingInfo {
  styleId: string;
  styleName: string;
  styleType: string;
  description?: string;
}

export interface VariableBindingInfo {
  variableId: string;
  variableName: string;
  collectionName?: string;
  resolvedType: VariableResolvedType;
  value?: VariableValue;
  aliasOfVariableId?: string;
  aliasOfName?: string;
}

export interface TextSegmentInfo {
  nodeId?: string;
  start: number;
  end: number;
  characters: string;
  fontName?: FontNameInfo;
  fontWeight?: number;
  fontSize?: number;
  lineHeight?: string | number;
  letterSpacing?: string | number;
  textCase?: string;
  textDecoration?: string;
  fills?: PaintInfo[];
  hyperlink?: string | null;
}

export interface ComponentRef {
  id: string;
  name: string;
  type?: string;
  remote?: boolean;
}

export interface NodeSupplement {
  schemaVersion: number;
  nodeId: string;
  pageId?: string;
  styleMap?: Record<string, StyleInfo>;
  variableMap?: Record<string, VariableInfo>;
  boundVariables?: Record<string, VariableBindingInfo[]>;
  boundVariablesByNode?: Record<string, Record<string, VariableBindingInfo[]>>;
  explicitVariableModes?: Record<string, string>;
  styledTextSegments?: TextSegmentInfo[];
  componentProperties?: Record<string, ComponentPropertyDefinitionInfo>;
  variantProperties?: Record<string, string>;
  mainComponent?: ComponentRef;
  reactions?: PrototypeReaction[];
  constraints?: unknown;
  layoutGrids?: unknown;
  unsupported?: string[];
  warnings?: string[];
}

export interface JobBase {
  id: string;
  sessionId: string;
  documentId: string;
  type: JobType;
  createdAt: IsoTimestamp;
  deadlineAt: IsoTimestamp;
  attempt: number;
}

export type JobParams =
  | { type: "document.info" }
  | { type: "pages.list" }
  | { type: "page.screens"; pageId: string; includeComponents?: boolean }
  | { type: "selection.get" }
  | { type: "node.get"; nodeId: string }
  | { type: "node.children"; nodeId: string; depth?: number }
  | {
      type: "node.design";
      nodeId: string;
      includeSupplement?: boolean;
      includeStyles?: boolean;
      includeVariables?: boolean;
      includePrototype?: boolean;
    }
  | {
      type: "node.export";
      nodeId: string;
      format: RasterFormat;
      scale?: number;
      quality?: number;
      svgOutlineText?: boolean;
      contentsOnly?: boolean;
    }
  | {
      type: "node.assets";
      nodeId: string;
      strategy: "images" | "icons" | "all";
      maxAssets?: number;
      maxBytes?: number;
    }
  | { type: "variables.list" }
  | { type: "styles.list" }
  | { type: "components.list"; pageId?: string }
  | { type: "prototype.list"; pageId?: string };

export type Job = JobBase & JobParams;

export interface ArtifactDeclaration {
  id: string;
  name: string;
  kind: ArtifactKind;
  mime: string;
  size: number;
  sha256?: string;
}

export interface JobResultMessage {
  jobId: string;
  status: "ok" | "error" | "cancelled";
  payload?: unknown;
  error?: BridgeErrorPayload;
  artifacts?: ArtifactDeclaration[];
}

export type DocumentInfoPayload = FigmaDocumentInfo;

export interface PageScreensPayload {
  page: PageRef;
  screens: ScreenInfo[];
  sections: SectionInfo[];
  components: ComponentInfo[];
  prototype?: PrototypeInfo;
}

export interface SelectionPayload {
  pageId: string;
  pageName: string;
  nodes: NodeSummary[];
}

export interface NodePayload {
  node: NodeSummary;
}

export interface NodeChildrenPayload {
  nodes: NodeSummary[];
  depth: number;
}

export interface DesignPayload {
  summary: NodeSummary;
  unsupported: string[];
}

export interface ExportPayload {
  format: string;
  scale?: number;
  quality?: number;
  width?: number;
  height?: number;
}

export interface AssetSkipInfo {
  nodeId?: string;
  name?: string;
  reason: string;
}

export interface AssetsPayload {
  assets: ArtifactDeclaration[];
  skipped: AssetSkipInfo[];
}

export interface VariablesPayload {
  collections: VariableCollectionInfo[];
  variables: VariableInfo[];
  unsupported?: string[];
}

export interface StylesPayload {
  styles: StyleInfo[];
  unsupported?: string[];
}

export interface ComponentsPayload {
  components: ComponentInfo[];
  unsupported?: string[];
}

export interface PrototypePayload {
  prototype: PrototypeInfo;
  unsupported?: string[];
}

export interface ServerLimits {
  pollTimeoutMs: number;
  jobTimeoutMs: number;
  maxArtifactBytes: number;
  maxQueueSize: number;
}

export interface SessionCredentials {
  sessionId: string;
  sessionToken: string;
}

export interface PairRequest {
  code: string;
  protocolVersion: number;
  pluginVersion: string;
  deviceName?: string;
  document: PluginDocumentDescriptor;
}

export interface PairResponse {
  protocolVersion: number;
  serverVersion: string;
  deviceId: string;
  deviceToken: string;
  session: SessionCredentials;
  limits: ServerLimits;
}

export interface ConnectRequest {
  deviceToken: string;
  protocolVersion: number;
  pluginVersion: string;
  document: PluginDocumentDescriptor;
}

export interface ConnectResponse {
  protocolVersion: number;
  serverVersion: string;
  session: SessionCredentials;
  limits: ServerLimits;
}

export interface HeartbeatRequest {
  sessionId: string;
}

export interface HeartbeatResponse {
  ok: true;
  serverTime: IsoTimestamp;
}

export interface SessionInfo {
  id: string;
  deviceId?: string;
  documentId: string;
  documentName: string;
  pageCount: number;
  currentPageName: string;
  state: SessionState;
  connectedAt: IsoTimestamp;
  lastSeenAt: IsoTimestamp;
  pluginVersion: string;
  clientName?: string;
}

export interface ExportOptions {
  pngScale?: number;
  jpgQuality?: number;
  svgOutlineText?: boolean;
  assetStrategy?: "images" | "icons" | "all";
  includeSupplement?: boolean;
  includeStyles?: boolean;
  includeVariables?: boolean;
  includePrototype?: boolean;
  includeJson?: boolean;
}

export interface ExportItemSpec {
  id?: string;
  nodeId: string;
  name?: string;
  pageId?: string;
  pageName?: string;
  formats: ExportFormat[];
  options?: ExportOptions;
}

export interface CreateExportRequest {
  sessionId?: string;
  documentId?: string;
  items: ExportItemSpec[];
  reuseFingerprints?: Record<string, string>;
  options?: {
    continueOnError?: boolean;
    timeoutMs?: number;
  };
}

export interface ExportArtifactInfo {
  id: string;
  name: string;
  kind: ArtifactKind;
  mime: string;
  size: number;
  sha256: string;
  format?: string;
}

export interface ExportItemResult {
  id: string;
  nodeId: string;
  name?: string;
  pageId?: string;
  pageName?: string;
  status: ExportItemStatus;
  fingerprint?: string;
  artifacts: ExportArtifactInfo[];
  reused?: string[];
  error?: BridgeErrorPayload;
  summary?: NodeSummary;
  startedAt?: IsoTimestamp;
  finishedAt?: IsoTimestamp;
}

export interface ExportProgress {
  total: number;
  queued: number;
  running: number;
  completed: number;
  skipped: number;
  failed: number;
  cancelled: number;
}

export interface ExportSession {
  id: string;
  documentId: string;
  sessionId: string;
  status: ExportStatus;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
  finishedAt?: IsoTimestamp;
  items: ExportItemResult[];
  progress: ExportProgress;
  options?: CreateExportRequest["options"];
}

export interface CacheArtifact {
  sha256: string;
  size: number;
  mime: string;
  kind: ArtifactKind;
  name?: string;
  createdAt: IsoTimestamp;
}

export interface CacheEntry {
  id: string;
  nodeId: string;
  nodeName?: string;
  pageId?: string;
  format: string;
  settingsKey: string;
  fingerprint?: string;
  artifactSha256: string;
  createdAt: IsoTimestamp;
}

export interface CacheDocumentIndex {
  schemaVersion: number;
  documentId: string;
  documentName: string;
  updatedAt: IsoTimestamp;
  artifacts: Record<string, CacheArtifact>;
  entries: CacheEntry[];
}

export interface CacheDocumentStatus {
  documentId: string;
  documentName: string;
  bytes: number;
  artifactCount: number;
  entryCount: number;
  updatedAt?: IsoTimestamp;
}

export interface CacheStatus {
  home: string;
  totalBytes: number;
  documentCount: number;
  artifactCount: number;
  entryCount: number;
  documents: CacheDocumentStatus[];
}

export interface ManifestFile {
  path: string;
  kind: string;
  sha256: string;
  size: number;
  mime?: string;
}

export interface ManifestItem {
  id: string;
  nodeId: string;
  name: string;
  pageId: string;
  pageName: string;
  category?: string;
  index: number;
  dir: string;
  fingerprint: string;
  status: "complete" | "partial" | "failed";
  files: ManifestFile[];
  error?: BridgeErrorPayload;
}

export interface ManifestFailure {
  nodeId: string;
  name?: string;
  error: BridgeErrorPayload;
}

export interface DesignManifest {
  schemaVersion: number;
  generator: string;
  version: string;
  exportedAt: IsoTimestamp;
  document: { localId: string; name: string };
  profile?: string;
  outputRoot: string;
  counts: {
    total: number;
    complete: number;
    partial: number;
    failed: number;
    skipped?: number;
  };
  items: ManifestItem[];
  failures: ManifestFailure[];
  warnings: string[];
}

export interface ExportProfileCategory {
  id: string;
  label?: string;
  page?: string;
  include?: string[];
  exclude?: string[];
  device?: string;
  theme?: string;
  formats?: ExportFormat[];
  pngScale?: number;
  output?: string;
}

export interface ExportProfile {
  schemaVersion: number;
  name: string;
  description?: string;
  documentNameHint?: string;
  categories: ExportProfileCategory[];
  exclude?: {
    namePatterns?: string[];
    nodeTypes?: string[];
    pages?: string[];
  };
  expected?: Record<string, number>;
  defaults?: ExportOptions;
  output?: {
    root?: string;
    screenDir?: string;
  };
}

export interface ServerStatus {
  name: string;
  version: string;
  protocolVersion: number;
  port: number;
  uptimeSeconds: number;
  sessions: SessionInfo[];
  cache: CacheStatus;
  pairing: { available: boolean; expiresAt?: IsoTimestamp };
  limits: ServerLimits;
}

export interface ApiSuccess<T> {
  ok: true;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiFailure {
  ok: false;
  error: BridgeErrorPayload;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export interface CliMeta {
  server?: string;
  sessionId?: string;
  documentId?: string;
  durationMs?: number;
  cached?: boolean;
  source?: "live" | "cache";
  nextCursor?: string;
}

export interface CliSuccess<T> {
  ok: true;
  data: T;
  meta?: CliMeta;
}

export interface CliFailure {
  ok: false;
  error: BridgeErrorPayload;
  meta?: CliMeta;
}
