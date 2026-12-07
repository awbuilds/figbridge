# Server API

FigBridge exposes two HTTP surfaces on the same loopback listener:

- **CLI routes** under `/v1/*` for the `figbridge` executable and for scripts.
- **Plugin routes** under `/v1/plugin/*` for the Figma development plugin.

The normative wire contract is [PROTOCOL.md](PROTOCOL.md). This document is the practical
reference: authentication, envelopes, routes, examples, limits and errors. If the two ever
disagree, `packages/shared` is the source of truth and both documents must be fixed.

Base URL: `http://127.0.0.1:3846`. Loopback only. There is no hosted variant.

Environment overrides: `FIGBRIDGE_HOST`, `FIGBRIDGE_PORT`, `FIGBRIDGE_LOG_LEVEL`,
`FIGBRIDGE_LOG_PRETTY` (server) and `FIGBRIDGE_SERVER_URL`, `FIGBRIDGE_TOKEN` (clients).
Explicit flags win over the environment.

## Authentication

| Credential    | Held by                       | Sent on                                           | Stored as                                        |
| ------------- | ----------------------------- | ------------------------------------------------- | ------------------------------------------------ |
| CLI token     | `figbridge` CLI, your scripts | every CLI route except `/health`                  | `~/.figbridge/state/cli-token`, mode `0600`      |
| Device token  | Figma plugin                  | `POST /v1/plugin/connect`                         | `figma.clientStorage`; server keeps SHA-256 only |
| Session token | Figma plugin                  | long-poll, heartbeat, artifact upload, job result | plugin memory; server keeps SHA-256 only         |

The CLI token is created by `figbridge start`. Never paste it into a shell history or a
bug report. The examples below read it from the file at request time and never print it:

```bash
curl -s http://127.0.0.1:3846/health

curl -s \
  -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  http://127.0.0.1:3846/v1/status
```

Plugin credentials are issued through pairing. `figbridge connect` creates a single-use
code; the user types it into the plugin. The plugin then calls `POST /v1/plugin/pair` with
the code and receives a device token plus a session. Later runs call
`POST /v1/plugin/connect` with the stored device token and receive a fresh session.

## Response envelopes

CLI routes wrap JSON:

```json
{ "ok": true, "data": {}, "meta": { "requestId": "req_..." } }
```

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

Plugin routes return the direct typed payloads from `packages/shared/src/types.ts`
(`PairResponse`, `ConnectResponse`, `Job`, `HeartbeatResponse`, and the job-result
acknowledgement). They are the only routes that emit CORS headers.

Binary routes stream raw bytes with `Content-Type`, `Content-Length`,
`Content-Disposition` and `X-FigBridge-Sha256`.

## Endpoint table

`GET /health` is the only unauthenticated route and returns liveness plus version only.

| Method | Path                                    | Purpose                                            |
| ------ | --------------------------------------- | -------------------------------------------------- |
| GET    | `/health`                               | Liveness and version, no auth                      |
| GET    | `/v1/status`                            | Server, sessions, cache, pairing, limits           |
| POST   | `/v1/shutdown`                          | Graceful shutdown                                  |
| POST   | `/v1/pairing-codes`                     | Create a one-time pairing code                     |
| GET    | `/v1/sessions`                          | List sessions                                      |
| DELETE | `/v1/sessions/:id`                      | Revoke one session                                 |
| GET    | `/v1/devices`                           | List paired devices                                |
| DELETE | `/v1/devices`                           | Revoke every device and session                    |
| GET    | `/v1/document`                          | Live document info                                 |
| GET    | `/v1/pages`                             | Live page list                                     |
| GET    | `/v1/pages/:id/screens`                 | Screens, sections and components on a page         |
| GET    | `/v1/selection`                         | Current Figma selection                            |
| GET    | `/v1/nodes/:id`                         | Node summary                                       |
| GET    | `/v1/nodes/:id/children`                | Bounded child tree                                 |
| GET    | `/v1/nodes/:id/design`                  | Design JSON plus supplement                        |
| GET    | `/v1/nodes/:id/png`                     | PNG bytes (`?scale=`)                              |
| GET    | `/v1/nodes/:id/jpg`                     | JPG bytes (`?scale=`)                              |
| GET    | `/v1/nodes/:id/svg`                     | SVG bytes (`?outlineText=`)                        |
| GET    | `/v1/nodes/:id/pdf`                     | PDF bytes (best effort)                            |
| GET    | `/v1/variables`                         | Variables and collections                          |
| GET    | `/v1/styles`                            | Local styles                                       |
| GET    | `/v1/components`                        | Components, optional `?pageId=`                    |
| GET    | `/v1/prototype`                         | Prototype flows and reactions, optional `?pageId=` |
| GET    | `/v1/inventory`                         | Cached document inventory                          |
| POST   | `/v1/inventory/refresh`                 | Scan pages and refresh the inventory               |
| GET    | `/v1/search?q=&limit=`                  | Search the cached inventory                        |
| POST   | `/v1/exports`                           | Create an export session                           |
| GET    | `/v1/exports/:id`                       | Export progress and results                        |
| POST   | `/v1/exports/:id/cancel`                | Cancel remaining items                             |
| GET    | `/v1/exports/:id/artifacts/:artifactId` | Stream an artifact                                 |
| GET    | `/v1/cache/status`                      | Cache size and documents                           |
| POST   | `/v1/cache/clear`                       | Clear all or one document                          |

Live routes create a job for the selected document session. With no `?session=` and exactly
one online session, the server uses that session. With zero or several, it returns
`BAD_REQUEST` or `PLUGIN_OFFLINE`. `?cached=1` opts into cache-only answers where a route
supports it; cached answers are labelled with their source and timestamp.

### Plugin routes

| Method | Path                                           | Auth                     |
| ------ | ---------------------------------------------- | ------------------------ |
| POST   | `/v1/plugin/pair`                              | Pairing code in the body |
| POST   | `/v1/plugin/connect`                           | Device token in the body |
| POST   | `/v1/plugin/disconnect`                        | Session token            |
| POST   | `/v1/plugin/heartbeat`                         | Session token            |
| GET    | `/v1/plugin/jobs?waitMs=`                      | Session token            |
| POST   | `/v1/plugin/jobs/:jobId/artifacts/:artifactId` | Session token            |
| POST   | `/v1/plugin/jobs/:jobId/result`                | Session token            |

`GET /v1/plugin/jobs` returns `200` with one `Job`, or `204` when the wait expires. `waitMs`
is clamped to `[1000, 30000]`. One job may be in flight per session. Network errors use
bounded exponential backoff on the plugin side.

## Examples

### Health and status

```bash
curl -s http://127.0.0.1:3846/health
```

The response is the standard success envelope whose `data` contains `name`, `version`,
`protocolVersion` and `uptimeSeconds`. It needs no authentication and reveals nothing about
sessions or documents. Use `/v1/status` for sessions, cache and limits.

```bash
curl -s \
  -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  http://127.0.0.1:3846/v1/status
```

`data` follows `ServerStatus`: name, version, protocol version, port, uptime, sessions,
cache, pairing availability and server limits.

### Create a pairing code

```bash
curl -s -X POST \
  -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  -H "Content-Type: application/json" \
  -d '{"label":"MacBook Pro"}' \
  http://127.0.0.1:3846/v1/pairing-codes
```

```json
{
  "ok": true,
  "data": { "code": "7QK4M2XP", "expiresAt": "2026-12-07T10:10:00.000Z" },
  "meta": { "requestId": "req_..." }
}
```

The code is shown once, expires after 10 minutes, allows five attempts and is rate limited.
Creating a new code invalidates the previous unused code.

### Document and screens

```bash
curl -s -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  http://127.0.0.1:3846/v1/pages

curl -s -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  "http://127.0.0.1:3846/v1/pages/0:1/screens"
```

`/v1/document` returns `FigmaDocumentInfo` (local document ID, name, pages, current page,
selection, plugin and Figma versions). It deliberately does not present a Figma file key.

### Node PNG

```bash
curl -s \
  -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  -o home.png \
  -D headers.txt \
  "http://127.0.0.1:3846/v1/nodes/3:106/png?scale=2"
```

Binary responses include:

```text
Content-Type: image/png
Content-Length: 81234
Content-Disposition: attachment; filename="3-106.png"
X-FigBridge-Sha256: <lowercase hex digest>
X-FigBridge-Source: live
X-FigBridge-Artifact-Kind: png
```

`X-FigBridge-Source` is `live` or `cache`; use it instead of guessing whether a cached copy
was served.

`?scale=` accepts `0.1`–`4` for PNG and JPG. The Figma Plugin API does not expose a JPG
quality control, so the CLI does not offer a quality flag. Unsupported node and format
combinations return `UNSUPPORTED_NODE` or `UNSUPPORTED_FORMAT`; they never return a
fabricated image.

### Start an export session

```bash
curl -s -X POST \
  -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  -H "Content-Type: application/json" \
  -d '{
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
    "options": { "continueOnError": true }
  }' \
  http://127.0.0.1:3846/v1/exports
```

The response is an `ExportSession` with an `id` such as `exp_...` and per-item status.

### Poll an export

```bash
curl -s -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  http://127.0.0.1:3846/v1/exports/exp_...
```

Poll every 500–1000 ms, download newly completed artifacts, and stop when `status` is
terminal (`completed`, `partial`, `failed` or `cancelled`). Sessions are retained for at
least 24 hours, so a crashed client can resume downloads without re-exporting.

Artifacts are content-addressed:

```bash
curl -s -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  -o preview.png \
  http://127.0.0.1:3846/v1/exports/exp_.../artifacts/export
```

### Cancel

```bash
curl -s -X POST \
  -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  http://127.0.0.1:3846/v1/exports/exp_.../cancel
```

Cancellation marks queued items `cancelled` and sets a cancel flag for the running job.
In-flight Figma work is bounded by the job timeout. A cancelled export is not an error; the
CLI exits with code `7`.

### Cache

```bash
curl -s -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  http://127.0.0.1:3846/v1/cache/status

curl -s -X POST \
  -H "Authorization: Bearer $(cat ~/.figbridge/state/cli-token)" \
  -H "Content-Type: application/json" \
  -d '{"olderThanDays":30}' \
  http://127.0.0.1:3846/v1/cache/clear
```

`POST /v1/cache/clear` accepts `all: true`, `documentId`, or `olderThanDays` (0–3650).

## Error codes

Errors use the envelope above. `httpStatusForError` in `packages/shared/src/errors.ts` is
authoritative; this table mirrors it.

| Code                   | HTTP | Retryable | Meaning                                          |
| ---------------------- | ---- | --------- | ------------------------------------------------ |
| `BAD_REQUEST`          | 400  | no        | Malformed or contradictory request               |
| `VALIDATION_FAILED`    | 400  | no        | Zod rejected the body or query                   |
| `UNAUTHORIZED`         | 401  | no        | Missing or wrong bearer token                    |
| `FORBIDDEN`            | 403  | no        | Host/Origin or policy rejection                  |
| `NOT_FOUND`            | 404  | no        | Route or resource does not exist                 |
| `RATE_LIMITED`         | 429  | yes       | Too many requests in the window                  |
| `BODY_TOO_LARGE`       | 413  | no        | JSON body or result exceeds its cap              |
| `PAIRING_CODE_INVALID` | 401  | no        | Wrong code, too many attempts, or locked         |
| `PAIRING_CODE_EXPIRED` | 401  | no        | Code older than 10 minutes                       |
| `DEVICE_REVOKED`       | 401  | no        | Device was revoked                               |
| `SESSION_REVOKED`      | 401  | no        | Session was revoked                              |
| `PLUGIN_OFFLINE`       | 409  | yes       | No live session; use `--offline` for cache       |
| `PROTOCOL_MISMATCH`    | 400  | no        | Plugin protocol version differs from the server  |
| `QUEUE_FULL`           | 503  | yes       | Job queue is full                                |
| `JOB_TIMEOUT`          | 504  | yes       | Job deadline passed                              |
| `JOB_CANCELLED`        | 409  | no        | Job or export was cancelled                      |
| `NODE_NOT_FOUND`       | 404  | no        | Node ID is not in the document                   |
| `UNSUPPORTED_NODE`     | 422  | no        | Node type cannot support the operation           |
| `UNSUPPORTED_FORMAT`   | 422  | no        | Requested format is not exportable for this node |
| `EXPORT_FAILED`        | 500  | no        | Figma export threw or returned nothing usable    |
| `CACHE_MISS`           | 404  | no        | No cached artifact for the request               |
| `CACHE_CORRUPT`        | 500  | no        | Checksum or index mismatch                       |
| `OFFLINE`              | 409  | yes       | Cache-only mode had nothing to serve             |
| `SERVER_UNAVAILABLE`   | 503  | yes       | Server is down or shutting down                  |
| `PORT_IN_USE`          | 409  | no        | Requested port is already bound                  |
| `PATH_UNSAFE`          | 400  | no        | Path traversal or unsafe segment rejected        |
| `INTERNAL`             | 500  | no        | Unexpected server error                          |

The CLI maps these to the exit codes in [README.md](../README.md#output-and-exit-codes):

| Exit | Condition                                          |
| ---- | -------------------------------------------------- |
| `0`  | Success                                            |
| `1`  | General failure                                    |
| `2`  | Usage error                                        |
| `3`  | Server unavailable                                 |
| `4`  | Plugin offline (also `OFFLINE` in cache-only mode) |
| `5`  | Not found                                          |
| `6`  | Timeout                                            |
| `7`  | Cancelled                                          |
| `8`  | Validation failure                                 |
| `9`  | Authentication or pairing failure                  |
| `10` | Cache miss                                         |

## Rate limits

Defaults come from `packages/bridge-server/src/config.ts` and apply per client within a
60-second window.

| Bucket                 | Requests per minute |
| ---------------------- | ------------------- |
| CLI reads              | 12,000              |
| CLI writes             | 120                 |
| Pairing code creation  | 30                  |
| Pairing attempts       | 120                 |
| Plugin pair            | 60                  |
| Plugin connect         | 60                  |
| Plugin long-poll       | 6000                |
| Plugin artifact upload | 60,000              |

Exceeding a bucket returns `RATE_LIMITED` with HTTP 429. A plugin that reconnects in a tight
loop will hit its bucket; the plugin applies bounded backoff instead.

## Size limits

| Item                     | Limit       |
| ------------------------ | ----------- |
| JSON request body        | 1 MiB       |
| Job result body          | 32 MiB      |
| Single artifact          | 64 MiB      |
| Job JSON payload         | 16 MiB      |
| Artifacts per job        | 100         |
| Queue depth              | 256         |
| Export items per session | 2000        |
| Formats per item         | 8           |
| Poll wait                | 1–30 s      |
| Job timeout              | up to 120 s |
| PNG scale                | 0.1–4       |

## Host, Origin and CORS

- The listener binds `127.0.0.1` by default and refuses non-loopback bind addresses.
- `Host` must be a loopback host (`127.0.0.1`, `localhost`, `::1`) with the correct port.
  Requests with foreign `Host` headers are rejected with `FORBIDDEN`. This blocks DNS
  rebinding from a browser on the same machine.
- Plugin routes accept a missing origin, `null`, or Figma's own origins. Because the Figma
  plugin iframe has a null origin, plugin responses use `Access-Control-Allow-Origin: *`.
  That is safe here because every plugin route also requires a high-entropy bearer token and
  no cookies or ambient credentials are involved.
- CLI routes emit no CORS headers. A web page in a browser cannot read CLI responses, even
  on loopback.
- Credentials are never sent as cookies.

## Versioning

CLI routes are versioned by the `/v1` prefix. The plugin sends `protocolVersion` on pair and
connect. A mismatch returns `PROTOCOL_MISMATCH` with the supported version, and the plugin UI
shows an "update FigBridge" message rather than retrying forever. The server never silently
accepts an incompatible major version.

## Notes for scripts

- Treat `data` as the payload and `meta` as diagnostics. Do not parse human-readable output.
- Check the HTTP status and the `ok` field; both are reliable.
- `retryable` is a hint, not a license to retry blindly. Back off with jitter.
- Do not log `Authorization` headers or pairing codes.
- A `204` from the plugin long-poll is normal and carries no body.
- Cached answers include their source and timestamp. Never present them as live results.
