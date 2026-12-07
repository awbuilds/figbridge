# Architecture

FigBridge is a local-first, read-only bridge between Figma Desktop and any coding agent
that can run shell commands.

```text
┌──────────────────────┐        authenticated HTTP long-poll        ┌─────────────────────┐
│ Figma Desktop        │  ───────────────────────────────────────▶  │ Bridge server       │
│ development plugin   │  ◀───────────────────────────────────────  │ 127.0.0.1:3846      │
│ (official Plugin API)│            jobs + artifacts                │ Fastify + queue      │
└──────────────────────┘                                            └──────────┬──────────┘
                                                                               │ cache / state
                                                                               ▼
                                                                    ~/.figbridge/
                                                                               │
                                                                    ┌──────────▼──────────┐
                                                                    │ figbridge CLI       │
                                                                    │ exports, specs,     │
                                                                    │ manifests, cache    │
                                                                    └──────────┬──────────┘
                                                                               │ files
                                                                    ┌──────────▼──────────┐
                                                                    │ Agent (OpenCode,    │
                                                                    │ Claude Code, Codex) │
                                                                    └─────────────────────┘
```

## Modules

| Module                   | Responsibility                                                                                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/figma-plugin`  | Runs inside Figma Desktop. Pairs with the server, long-polls for jobs, reads the current document through the official Plugin API, exports and uploads artifacts. Never writes to the document. |
| `packages/bridge-server` | Loopback Fastify server. Pairing, sessions, job queue, long-poll, artifact streaming, cache, auth, rate limits, structured errors.                                                              |
| `packages/cli`           | `figbridge` executable. Human/JSON output, live queries, offline cache access, exports, deterministic specs, manifests, batch orchestration.                                                    |
| `packages/shared`        | Frozen protocol v1 types/schemas, error codes, cache paths, filesystem/sanitization helpers.                                                                                                    |
| `website`                | Static Astro site deployed to GitHub Pages.                                                                                                                                                     |

## Key decisions

1. **License AGPL-3.0-only.** The PRD originally said MIT; the project owner explicitly
   chose AGPL-3.0. See `docs/adr/0001-license.md`.
2. **Development plugin, not a Community plugin.** Localhost access is a development
   feature (`networkAccess.devAllowedDomains`). The plugin is distributed as source and a
   release zip, imported via _Plugins → Development → Import plugin from manifest_.
3. **No `figma.fileKey`.** It is restricted to private organisation plugins. Document
   identity is derived from the document name and page IDs and is explicitly local.
4. **JSON_REST_V1 is local.** The Plugin API's `JSON_REST_V1` export is not a REST request.
   No Figma REST endpoint or token is used anywhere.
5. **The plugin initiates all traffic.** The server cannot call the Plugin API directly.
   Long-polling keeps connection management and reconnection simple.
6. **The CLI writes project files; the server writes only its cache.** This avoids
   arbitrary path writes triggered by plugin requests.
7. **Frozen shared contract.** Parallel implementation is only safe after the v1 schemas
   are agreed. `packages/shared` is owned by the orchestrator.
8. **Deterministic specs.** `spec.md` is generated locally from extracted data without an
   AI service and without timestamps, so identical inputs produce identical bytes.
9. **Untrusted design content.** Text layers and exported data are data, never
   instructions. The spec generator emits an explicit warning and never executes SVGs.

## Failure model

- Plugin offline: live routes fail with `PLUGIN_OFFLINE`; `--offline` reads cache only.
- Job timeout: the queued item fails with `JOB_TIMEOUT`; batch export continues when
  `continueOnError` is enabled.
- Server restart: device tokens and session hashes are persisted; the plugin reconnects
  with backoff. In-flight jobs are marked failed and can be retried.
- Corrupt cache: checksum mismatch is treated as a miss, never as fresh data.
- Cancellation: distinct status and exit code; not logged as an export failure.

## Scale notes

- One job in flight per document session; multiple document sessions are supported.
- Batch exports process items sequentially and write atomically, with bounded memory.
- JSON fingerprints provide reliable change detection for design data; PNG-only commands
  document that no change detection is available without a design export.
