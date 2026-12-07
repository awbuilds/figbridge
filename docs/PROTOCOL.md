# FigBridge Protocol v1

Status: **frozen for v0.0.1**. The TypeScript source of truth is
`packages/shared/src/{constants,types,schemas}.ts`. This document explains the wire
contract; if the two disagree, the shared package wins and this document must be fixed.

- Product: FigBridge
- Version: 0.0.1
- Protocol version: **1**
- Server: `http://127.0.0.1:3846` for the CLI/API; the plugin uses `http://localhost:3846`
  because Figma rejects IPv4 literals in `devAllowedDomains`. The server listens on both
  loopback families (`127.0.0.1` and `::1`).
- Encoding: JSON unless stated otherwise
- Timestamps: ISO 8601 UTC strings

## 1. Trust boundaries and authentication

There are three credential classes:

| Credential    | Held by         | Used on                                      | Storage                                           |
| ------------- | --------------- | -------------------------------------------- | ------------------------------------------------- |
| CLI token     | `figbridge` CLI | every non-plugin `/v1/*` route               | `~/.figbridge/state/cli-token`, mode 0600         |
| Device token  | plugin          | `POST /v1/plugin/connect`                    | `figma.clientStorage`; server stores only SHA-256 |
| Session token | plugin          | job poll, heartbeat, artifact upload, result | plugin memory; server stores only SHA-256         |

The plugin initiates every connection. The server never calls into Figma.

### Pairing (explicit user approval)

`figbridge connect` asks the server to create a single-use pairing code. The user types
that code into the plugin UI. A successful pairing creates a device token and a session.
The code is displayed only once, expires after 10 minutes, allows at most 5 attempts, and
is rate limited.

```http
POST /v1/plugin/pair
Content-Type: application/json

{
  "code": "7QK4M2XP",
  "protocolVersion": 1,
  "pluginVersion": "0.0.1",
  "deviceName": "MacBook Pro · Figma Desktop",
  "document": {
    "localId": "doc_4f2a91c3b77e1d02",
    "name": "BabySpend",
    "pageCount": 3,
    "pages": [{ "id": "0:1", "name": "01 Light", "index": 0, "isCurrent": true }],
    "currentPageId": "0:1",
    "currentPageName": "01 Light"
  }
}
```

Response:

```json
{
  "protocolVersion": 1,
  "serverVersion": "0.0.1",
  "deviceId": "dev_6d0f2c81a4b9e355",
  "deviceToken": "<32-byte base64url>",
  "session": { "sessionId": "ses_...", "sessionToken": "<32-byte base64url>" },
  "limits": {
    "pollTimeoutMs": 25000,
    "jobTimeoutMs": 30000,
    "maxArtifactBytes": 67108864,
    "maxQueueSize": 256
  }
}
```

The plugin stores the device token and server URL in `figma.clientStorage` under a
plugin-scoped key. It never stores the session token beyond the current run.

### Reconnect

On a later run the plugin calls `POST /v1/plugin/connect` with the stored device token and
the current document descriptor. The server issues a fresh session token. Pairing is not
needed again until the user chooses **Disconnect / Forget device** or the device is revoked.

### Local document identity

Ordinary development plugins do not receive `figma.fileKey` (it is restricted to private
organisation plugins). The plugin derives `localId` with
`computeLocalDocumentId(root.name, pageIds)` from `@figbridge/shared`. The value is a local
identifier, never presented as a Figma file key. If a document name or its page IDs change,
the identity changes and the cache treats it as a new document.

## 2. Plugin long-poll

```http
GET /v1/plugin/jobs?waitMs=25000
Authorization: Bearer <sessionToken>
```

- Returns `200` with one `Job` when work is available.
- Returns `204` when the wait expires without a job.
- Every successful poll refreshes the session heartbeat.
- The plugin must not have more than one in-flight job per session.
- Network errors use bounded exponential backoff (1s → 2s → 4s → 8s → 15s, with jitter);
  a successful poll resets the backoff.
- `waitMs` is clamped to `[1000, 30000]`.

Job shape (`type` is the discriminant):

```json
{
  "id": "job_0a91c2ff31d7",
  "sessionId": "ses_...",
  "documentId": "doc_4f2a91c3b77e1d02",
  "type": "node.export",
  "createdAt": "2026-12-07T10:00:00.000Z",
  "deadlineAt": "2026-12-07T10:00:30.000Z",
  "attempt": 0,
  "nodeId": "3:106",
  "format": "png",
  "scale": 2
}
```

## 3. Jobs

| Type              | Params                                         | Payload                     |
| ----------------- | ---------------------------------------------- | --------------------------- |
| `document.info`   | —                                              | `DocumentInfoPayload`       |
| `pages.list`      | —                                              | `PageRef[]`                 |
| `page.screens`    | `pageId`, optional `includeComponents`         | `PageScreensPayload`        |
| `selection.get`   | —                                              | `SelectionPayload`          |
| `node.get`        | `nodeId`                                       | `NodePayload`               |
| `node.children`   | `nodeId`, optional `depth`                     | `NodeChildrenPayload`       |
| `node.design`     | `nodeId`, optional extraction flags            | `DesignPayload` + artifacts |
| `node.export`     | `nodeId`, `format`, optional `scale`/`quality` | `ExportPayload` + artifact  |
| `node.assets`     | `nodeId`, `strategy`, caps                     | `AssetsPayload` + artifacts |
| `variables.list`  | —                                              | `VariablesPayload`          |
| `styles.list`     | —                                              | `StylesPayload`             |
| `components.list` | optional `pageId`                              | `ComponentsPayload`         |
| `prototype.list`  | optional `pageId`                              | `PrototypePayload`          |

### `node.design`

The plugin exports the node with the official Plugin API:

```ts
const design = await node.exportAsync({ format: "JSON_REST_V1" });
```

`JSON_REST_V1` is a local Plugin API export. It is **not** a request to `api.figma.com`.

The plugin uploads two artifacts:

| Artifact id  | Kind         | MIME               | Contents                                                                                |
| ------------ | ------------ | ------------------ | --------------------------------------------------------------------------------------- |
| `design`     | `design`     | `application/json` | the REST-shaped node object                                                             |
| `supplement` | `supplement` | `application/json` | `NodeSupplement` (variables, bindings, styled text ranges, prototype, unsupported list) |

The job payload contains only the node summary and unsupported-property list. The server
computes SHA-256 digests while streaming uploads.

### `node.export`

Formats: `png`, `jpg`, `svg`, `pdf`. `json` is handled by `node.design`.
`quality` is reserved for compatibility: the Figma Plugin API exposes no JPG quality control,
so a plugin may ignore it and must not claim it was applied. Capabilities are checked by the plugin before calling `exportAsync`; unsupported nodes
return `UNSUPPORTED_NODE`/`UNSUPPORTED_FORMAT` instead of fabricated output.

The plugin uploads one artifact whose `kind` matches the format and whose id is `export`.

### `node.assets`

Strategies:

- `images` (default): deduplicated original bytes for image fills reachable in the subtree.
- `icons`: named vector assets and small vector-only groups, capped and deduplicated.
- `all`: both.

Asset artifacts are uploaded before the result. The result lists declared artifacts and
skipped assets with reasons. Figma text is never turned into SVG instructions.

## 4. Artifact upload and result

```http
POST /v1/plugin/jobs/{jobId}/artifacts/{artifactId}
Authorization: Bearer <sessionToken>
Content-Type: application/octet-stream
X-FigBridge-Artifact-Name: preview.png
X-FigBridge-Artifact-Kind: png
X-FigBridge-Artifact-Mime: image/png

<raw bytes>
```

- `artifactId` must match `^[a-z0-9][a-z0-9._-]{0,127}$`.
- The job must belong to the authenticated session, be running, and not have expired.
- The body is streamed to a temporary file, hashed, then committed to the cache atomically.
- Maximum artifact size: 64 MiB (server-enforced). Maximum 100 artifacts per job.
- Re-uploading the same artifact id for the same job is rejected.

```http
POST /v1/plugin/jobs/{jobId}/result
Authorization: Bearer <sessionToken>
Content-Type: application/json

{
  "jobId": "job_...",
  "status": "ok",
  "payload": { "format": "png", "scale": 2, "width": 390, "height": 844 },
  "artifacts": [
    { "id": "export", "name": "preview.png", "kind": "png", "mime": "image/png", "size": 81234, "sha256": "<optional; server verifies>" }
  ]
}
```

`status` is `ok`, `error` or `cancelled`. Cancellation is not an error. An error result
must include a `BridgeErrorPayload`.

## 5. Server API (CLI)

All routes require `Authorization: Bearer <CLI token>` except `GET /health`.

| Method | Path                                    | Purpose                                           |
| ------ | --------------------------------------- | ------------------------------------------------- |
| GET    | `/health`                               | unauthenticated liveness + version only           |
| GET    | `/v1/status`                            | server, sessions, cache, pairing and limits       |
| POST   | `/v1/shutdown`                          | graceful shutdown                                 |
| POST   | `/v1/pairing-codes`                     | create a one-time pairing code                    |
| GET    | `/v1/sessions`                          | list sessions                                     |
| DELETE | `/v1/sessions/:id`                      | revoke a session                                  |
| GET    | `/v1/devices`                           | list paired devices                               |
| DELETE | `/v1/devices`                           | revoke every device and session (true disconnect) |
| GET    | `/v1/document`                          | live document info                                |
| GET    | `/v1/pages`                             | live page list                                    |
| GET    | `/v1/pages/:id/screens`                 | screens/sections/components on a page             |
| GET    | `/v1/selection`                         | current selection                                 |
| GET    | `/v1/nodes/:id`                         | node summary                                      |
| GET    | `/v1/nodes/:id/children`                | bounded child tree                                |
| GET    | `/v1/nodes/:id/design`                  | design JSON + supplement (one-off job)            |
| GET    | `/v1/nodes/:id/png`                     | PNG (one-off export)                              |
| GET    | `/v1/nodes/:id/svg`                     | SVG (one-off export)                              |
| GET    | `/v1/variables`                         | variables and collections                         |
| GET    | `/v1/styles`                            | local styles                                      |
| GET    | `/v1/components`                        | components, optionally per page                   |
| GET    | `/v1/prototype`                         | prototype flows/reactions                         |
| GET    | `/v1/inventory`                         | cached document inventory                         |
| POST   | `/v1/inventory/refresh`                 | scan pages and refresh the cached inventory       |
| GET    | `/v1/search?q=`                         | search the cached inventory                       |
| POST   | `/v1/exports`                           | create an export session                          |
| GET    | `/v1/exports/:id`                       | export progress/results                           |
| POST   | `/v1/exports/:id/cancel`                | cancel remaining items                            |
| GET    | `/v1/exports/:id/artifacts/:artifactId` | stream an artifact                                |
| GET    | `/v1/cache/status`                      | cache size and documents                          |
| POST   | `/v1/cache/clear`                       | clear cache (all or one document)                 |

Live routes create a job for the selected document session. If the session is offline,
they fail with `PLUGIN_OFFLINE` unless the command explicitly asks for cached data
(`--offline` / `?cached=1`). Cached data is never presented as live data.

### Export sessions

```http
POST /v1/exports
{
  "sessionId": "ses_...",
  "items": [
    {
      "id": "03-home",
      "nodeId": "3:106",
      "pageId": "0:1",
      "pageName": "01 Light",
      "formats": ["json", "png", "svg"],
      "options": { "pngScale": 2, "assetStrategy": "images" }
    }
  ],
  "reuseFingerprints": { "03-home": "<sha256 of the previous design.json>" },
  "options": { "continueOnError": true }
}
```

The server processes items sequentially using plugin jobs. For each item it exports the
design once (needed for the fingerprint and `design.json`), then the requested formats.
When `reuseFingerprints[itemId]` matches the fresh design fingerprint and cached artifacts
exist for the same settings, those artifacts are reused and the item lists them in
`reused`.

Artifact ids are opaque and **unique within an export session** (the server scopes them per
item). Clients must use the ids returned by the session rather than guessing `design` or `png`.

`ExportSession` contains per-item status, artifacts (id, name, kind, MIME, size, SHA-256),
fingerprint, summary, and structured errors. Cancellation marks queued items cancelled and
sets a cancel flag for the running job; in-flight Figma work is bounded by the job timeout.

## 6. Cache layout

```text
~/.figbridge/
├── state/
│   ├── cli-token          0600
│   ├── runtime.json       0600
│   ├── devices.json       token hashes only
│   ├── sessions.json      token hashes only
│   └── pairing.json       code hashes only
├── cache/<documentId>/
│   ├── index.json
│   ├── artifacts/<sha256>
│   ├── exports/<exportId>.json
│   └── snapshots/<name>.json
├── logs/bridge.log
└── run/bridge.pid
```

- Artifacts are content-addressed by SHA-256.
- All writes go through a temporary file, fsync and rename.
- The cache index is the authoritative list of artifacts and their node/format/settings
  mapping. Entries with a missing or mismatched artifact are treated as cache misses.
- `FIGBRIDGE_HOME` overrides the root directory (tests and CI).
- Server directories are created mode 0700 and files mode 0600 where the platform supports it.

## 7. Errors

Every non-2xx JSON response is:

```json
{
  "ok": false,
  "error": {
    "code": "PLUGIN_OFFLINE",
    "message": "No plugin session is currently connected.",
    "details": {},
    "requestId": "req_...",
    "retryable": true
  }
}
```

Stable error codes live in `packages/shared/src/errors.ts`. Important ones:

- `VALIDATION_FAILED` — Zod rejected the request
- `UNAUTHORIZED` / `SESSION_REVOKED` / `DEVICE_REVOKED`
- `PAIRING_CODE_INVALID` / `PAIRING_CODE_EXPIRED`
- `PLUGIN_OFFLINE` — no live session; use `--offline` for cached data
- `QUEUE_FULL`, `JOB_TIMEOUT`, `JOB_CANCELLED`
- `UNSUPPORTED_NODE`, `UNSUPPORTED_FORMAT`
- `CACHE_MISS`, `CACHE_CORRUPT`, `OFFLINE`
- `PATH_UNSAFE`, `BODY_TOO_LARGE`, `RATE_LIMITED`, `INTERNAL`

## 8. Transport security

- Bind only `127.0.0.1` (default) or another loopback address.
- Validate `Host` against the loopback allowlist.
- Plugin routes accept a missing origin, `null`, or Figma's own origins. Other browser
  origins are rejected. Because Figma plugin iframes have a null origin, plugin route
  responses use `Access-Control-Allow-Origin: *`; this is safe because every route also
  requires a high-entropy bearer token and credentials/cookies are never used.
- Non-plugin routes emit no CORS headers.
- Request bodies are limited: 1 MiB JSON by default, 32 MiB job results, 64 MiB artifacts.
- Pairing is rate limited and lockout-protected. All tokens are compared in constant time
  and stored as SHA-256 hashes (except the CLI token file itself, which is mode 0600).
- Logs redact authorization headers, tokens and pairing codes. Design payloads are never
  logged in full.

## 9. Version negotiation

The plugin sends `protocolVersion`. A mismatch returns `PROTOCOL_MISMATCH` with the
server's supported version. The plugin UI shows an actionable "update FigBridge" message
instead of retrying forever. The server never silently accepts an incompatible major.

## 10. HTTP response conventions

### CLI routes (`/v1/*` except `/v1/plugin/*` and `/health`)

JSON responses are wrapped:

```json
{ "ok": true, "data": {}, "meta": { "requestId": "req_..." } }
```

Errors use the error envelope in section 7. Binary artifact routes
(`/v1/nodes/:id/png`, `/v1/nodes/:id/svg`, `/v1/exports/:id/artifacts/:artifactId`) stream
raw bytes with the correct `Content-Type`, `Content-Length`, `Content-Disposition` and
`X-FigBridge-Sha256` headers.

Every site route accepts `?session=<sessionId>`. Without it, the server uses the single
online session if exactly one exists, and otherwise fails with `BAD_REQUEST`/`PLUGIN_OFFLINE`.
`?cached=1` allows cache-only answers where documented; cached answers must be labelled
with their source and timestamp, never presented as live.

### Plugin routes (`/v1/plugin/*`)

Plugin routes return the direct typed payloads from `packages/shared/src/types.ts`
(`PairResponse`, `ConnectResponse`, `Job`, `JobResultMessage` acknowledgement, etc.).
They are authenticated with the session token (or device token for `connect`) and are the
only routes that emit CORS headers.

### Export session polling

`GET /v1/exports/:id` is cheap and returns the full session snapshot. Clients poll at
500–1000 ms intervals, download newly completed artifacts, and stop when the session is
terminal. Export sessions are retained for at least 24 hours so a crashed CLI can resume
downloads without re-exporting.

### Inventory

`POST /v1/inventory/refresh` accepts `{ "pageIds": ["0:1"] }` (omit for all pages) and
returns the refreshed `DocumentInventory`. It is the only operation that intentionally
loads several pages, and it is always explicit. `GET /v1/inventory` returns the cached
snapshot or `CACHE_MISS`. `GET /v1/search?q=` searches that snapshot.
