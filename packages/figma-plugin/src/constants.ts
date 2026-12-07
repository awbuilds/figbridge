/**
 * Plugin-local constants. The protocol contract lives in `@figbridge/shared`;
 * values here are operational tuning for the plugin sandbox only.
 */

import {
  DEFAULT_POLL_TIMEOUT_MS,
  MAX_ARTIFACT_BYTES,
  MAX_VECTOR_ASSETS,
  MAX_VECTOR_ASSET_BYTES,
} from "@figbridge/shared";

export const PLUGIN_DISPLAY_NAME = "FigBridge — Local";

/** Versioned client-storage key. Never store the session token. */
export const DEVICE_STORAGE_KEY = "figbridge.device.v1";

export const POLL_WAIT_MS = DEFAULT_POLL_TIMEOUT_MS;
export const POLL_REQUEST_TIMEOUT_MS = POLL_WAIT_MS + 7_000;
export const CONNECT_REQUEST_TIMEOUT_MS = 10_000;
export const HEARTBEAT_REQUEST_TIMEOUT_MS = 5_000;
export const UPLOAD_REQUEST_TIMEOUT_MS = 90_000;
export const RESULT_REQUEST_TIMEOUT_MS = 15_000;
export const HEALTH_REQUEST_TIMEOUT_MS = 3_000;

/** Heartbeat watchdog: send a heartbeat when no poll has completed for this long. */
export const HEARTBEAT_INTERVAL_MS = 10_000;
export const HEARTBEAT_STALE_AFTER_MS = 20_000;

/** Bounded exponential backoff, in order. Jitter is applied per delay. */
export const RECONNECT_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;

export const MAX_ARTIFACT_SIZE_BYTES = MAX_ARTIFACT_BYTES;

/** Traversal caps keep one job from locking the plugin on a huge file. */
export const MAX_SUBTREE_SCAN_NODES = 5_000;
export const MAX_PAGE_SCREENS = 5_000;
export const MAX_PAGE_SECTIONS = 2_000;
export const MAX_PAGE_COMPONENTS = 2_000;
export const MAX_PROTOTYPE_REACTIONS = 500;
export const MAX_COMPONENT_CHILDREN = 50;
export const MAX_TEXT_CHARACTERS = 10_000;
export const MAX_LAYER_NAME_CHARS = 80;
export const MAX_SELECTION_NAMES = 12;
export const DEFAULT_CHILD_DEPTH = 1;
export const MAX_CHILD_DEPTH = 4;
export const MAX_CHILD_NODES = 2_000;

/** Asset limits mirror the shared constants; job params may lower them, never raise. */
export const DEFAULT_IMAGE_ASSET_LIMIT = 50;
export const DEFAULT_ICON_ASSET_LIMIT: number = MAX_VECTOR_ASSETS;
export const DEFAULT_ASSET_BYTES = 20 * 1024 * 1024;
export const MAX_ICON_ASSET_BYTES: number = MAX_VECTOR_ASSET_BYTES;

export const UI_WIDTH = 380;
export const UI_HEIGHT = 560;
