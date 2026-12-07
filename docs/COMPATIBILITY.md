# Compatibility

FigBridge targets Figma Desktop through the official Plugin API. Everything that follows is
either implemented in the repository or an explicit limitation. Live Figma validation is
pending; see [ACCEPTANCE.md](ACCEPTANCE.md).

## Platforms

| Platform   | Status        | Notes                                                                                                 |
| ---------- | ------------- | ----------------------------------------------------------------------------------------------------- |
| macOS 14+  | Supported     | Primary development platform.                                                                         |
| Windows 11 | Supported     | PowerShell or Windows Terminal. ACLs replace POSIX modes.                                             |
| Linux      | Not supported | There is no Figma Desktop application for Linux, so the plugin cannot run.                            |
| WSL        | Not supported | The plugin runs in the Windows Figma app; keep the server on Windows and the CLI wherever you export. |
| Containers | Not supported | Loopback inside a container is not reachable from the Figma plugin. Do not publish the port.          |

## Figma

| Area               | Support                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| Figma Desktop      | Required for live requests. The browser editor does not run development plugins the same way.             |
| Figma plan         | Starter and paid plans, within Plugin API limits. FigBridge does not bypass plan restrictions.            |
| Plugin type        | Development plugin imported from `packages/figma-plugin/manifest.json`. Not published to Figma Community. |
| Document access    | `documentAccess: "dynamic-page"`, so pages load on demand.                                                |
| Network access     | `allowedDomains: ["none"]` plus `devAllowedDomains` for loopback port 3846.                               |
| Multiple documents | Several sessions can be connected at once; requests are document-scoped.                                  |

### Plugin API caveats

| Topic                | Behaviour                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `figma.fileKey`      | Not available to ordinary development plugins. FigBridge derives a local document ID from the name and page IDs.                                          |
| Dynamic pages        | Pages load asynchronously. Cross-page scans are explicit (`inventory/refresh`, `screens --all`, batch export) and can be slow on large files.             |
| Variables and styles | Read through async APIs (`getLocalVariablesAsync`, `getLocalVariableCollectionsAsync`, `getLocalStyle*Async`). Availability depends on the file and plan. |
| Variables limit      | Figma plan limits apply. Missing collections, modes or bindings are reported, not fabricated.                                                             |
| Text                 | Styled ranges and mixed styles are extracted where exposed. Font loading is not required for reading.                                                     |
| Images               | Original bytes are available only when the Plugin API exposes them. Remote library images may be unavailable and are listed as skipped with a reason.     |
| Vector assets        | SVG is intended for reusable assets and icons, not for reconstructing a whole screen.                                                                     |
| Prototype            | Flows and reactions are page-scoped in the Plugin API. Destinations outside the loaded page may be reported without a name.                               |
| PDF                  | Best effort. Some node types return `UNSUPPORTED_FORMAT`.                                                                                                 |
| Export size          | A single artifact is capped at 64 MiB by the server. Very large frames may need a lower scale.                                                            |
| Write access         | None in v0.0.1. No create, modify, move or delete calls.                                                                                                  |

## Node.js

| Version      | Status                                 |
| ------------ | -------------------------------------- |
| 22.23.4+     | Minimum supported                      |
| 24           | Supported                              |
| 26           | Supported (used for local development) |
| 20 and older | Not supported                          |

The `engines` field in `package.json` enforces the minimum. An older Node fails at install or
build time rather than at runtime.

## Agents

| Agent          | Integration                                                      |
| -------------- | ---------------------------------------------------------------- |
| OpenCode       | Shell commands plus `AGENTS.md`. See [OPENCODE.md](OPENCODE.md). |
| Claude Code    | Shell commands plus `CLAUDE.md`.                                 |
| Codex          | Shell commands plus `AGENTS.md`.                                 |
| Scripts and CI | `--json` output, documented exit codes, `--offline` reads.       |

No agent-specific SDK or MCP server is required. The interface is a CLI and a directory of
files.

## Feature status

Status reflects the release candidate. "Verified live" means it was exercised against Figma
Desktop 126.12.8 on macOS 27.2.1 on 2026-12-07; the full evidence is in
[INTEGRATION_TESTS.md](INTEGRATION_TESTS.md).

| Capability                                       | Status                                                       |
| ------------------------------------------------ | ------------------------------------------------------------ |
| Pairing and sessions                             | Verified live                                                |
| Document, page and screen listing                | Verified live                                                |
| Node summaries and child trees                   | Verified live                                                |
| Screenshot (PNG/JPG)                             | PNG verified live; JPG implemented and unit-tested           |
| JSON design export (`JSON_REST_V1` + supplement) | Verified live                                                |
| PNG, SVG, JPG export                             | PNG/SVG verified live; JPG implemented                       |
| PDF export                                       | Implemented; best effort and pending live                    |
| Variables, styles, components, prototype         | Verified live (23 variables → 13 light/dark tokens, 9 flows) |
| Deterministic `spec.md`                          | Implemented in `@figbridge/shared`                           |
| Token export (JSON, CSS, Markdown)               | Implemented in `@figbridge/shared` and the `tokens` command  |
| Export sessions and polling                      | Verified live                                                |
| Cache and offline reads                          | Verified live with Figma closed and the server stopped       |
| Batch export with resume                         | Verified live: 280/280, 137 resumed after a 429              |
| CLI command surface                              | Verified live for the core read/export path                  |
| HTTP API routes                                  | Verified live for the core routes                            |
| CI and release workflows                         | Workflow files exist; not verified in a run                  |

## Known limitations

- Core live integration is recorded (see INTEGRATION_TESTS.md); cancellation and an
  OpenCode implementation run remain pending.
- If two plugin sessions are online (for example after switching documents), pass `--session`
  or wait for the previous session to go stale; v0.0.1 refuses to guess between them.
- Read-only only. Editing designs, moving nodes or creating content is out of scope.
- No Linux support because Figma Desktop has no Linux build.
- No npm package and no Figma Community listing for v0.0.1.
- Change detection uses the design JSON fingerprint. PNG-only work cannot detect changes
  without exporting the design JSON.
- Batch exports are sequential. There is no parallel job execution per session.
- One job in flight per document session. Multiple sessions run independently.
- The plugin must stay open while live requests are processed.
- Generated specs are extraction plus heuristics, not a design review. Accessibility
  observations are automated hints.
- The local document identity changes if the document name or page IDs change.
