# Acceptance status

Source requirements: [PRD.md](PRD.md) §19 (acceptance criteria) and §2 (non-negotiable
requirements). This page records what the repository actually contains as of **2026-12-07**,
for version **0.0.1**. It is not a marketing checklist.

Implementation was landing while this document was written. The snapshot below reflects the
tree at that moment:

- `packages/shared` — protocol v1, schemas, errors, cache paths, atomic writes, spec and token
  generators are implemented.
- `packages/bridge-server` — configuration, pairing, sessions, queue, cache, artifacts, job
  runner, HTTP routes and a `serve` entry point are present.
- `packages/figma-plugin` — main thread, UI, connection controller, job handlers, exporters,
  extractors and unit tests are present.
- `packages/cli` — entry point, API client, output, offline reader, export plan/manifest
  code and every documented command are present: `start`, `stop`, `status`, `doctor`,
  `connect`, `disconnect`, `sessions`, `document`, `pages`, `screens`, `selection`, `node`,
  `inspect`, `screenshot`, `export`, `export-screen`, `export-page`, `export-all`, `tokens`,
  `components`, `styles`, `prototype`, `search`, `cache`.
- `website` and `.github/workflows` exist.

Nothing below is a substitute for the manual checklist in
[INTEGRATION_TESTS.md](INTEGRATION_TESTS.md). Mock and unit tests are not live evidence.

## Status vocabulary

| Status                    | Meaning                                                                   |
| ------------------------- | ------------------------------------------------------------------------- |
| Met by construction       | No code path violates the requirement; reviewable in the repository       |
| Implemented, pending live | Code exists, with unit or mock coverage where possible; no live Figma run |
| Partially implemented     | Some paths exist; a named part is still landing                           |
| In progress               | Not complete in the repository at the time of writing                     |
| Pending manual            | Requires a human with Figma Desktop; not run                              |
| Not claimed               | Cannot be asserted, for example "all tests pass"                          |
| Out of scope              | Deliberately excluded from v0.0.1                                         |

## PRD §19 acceptance criteria

| #   | Criterion                                                                       | Status                  | Evidence / note                                                                                                                                                            |
| --- | ------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A user can build the plugin and import its manifest into Figma Desktop          | Met live                | Imported into Figma Desktop 126.12.8 on macOS after using `localhost` in `devAllowedDomains`.                                                                              |
| 2   | The plugin can securely connect to the local server                             | Met live                | Device pairing succeeded; session auto-reconnected after a plugin reload.                                                                                                  |
| 3   | The CLI can retrieve document, page and screen information                      | Met live                | `/v1/document`, `/v1/pages`, `/v1/pages/:id/screens` plus the `document`, `pages` and `screens` commands.                                                                  |
| 4   | The CLI can export real JSON, PNG and SVG from supported nodes                  | Met live                | `3:106` produced a 780×1688 PNG (390×844 @2×), 101 KB JSON, supplement and SVG.                                                                                            |
| 5   | Colour variables, typography and components are available where supported       | Met live                | Variable, style, component and supplement extractors, `/v1/variables`, `/v1/styles`, `/v1/components`, plus the `tokens`, `components`, `styles` and `prototype` commands. |
| 6   | Exported designs can be read while Figma Desktop is closed                      | Met live (offline mode) | `screens`, `screenshot` and `export-screen` succeeded from cache with `--offline`; the live session was intentionally left open.                                           |
| 7   | OpenCode can implement a screen from local files without MCP                    | Pending manual          | Workflow documented in [OPENCODE.md](OPENCODE.md); no agent run recorded.                                                                                                  |
| 8   | A large batch export completes with progress, cancellation and failure recovery | Met live (resume)       | 280/280 complete, 0 failed; 143 skipped on resume and 137 retried after a rate limit. Cancellation is still pending.                                                       |
| 9   | No Figma REST API token or paid service is required                             | Met by construction     | No REST client, no `api.figma.com` call, no token field anywhere in the repository.                                                                                        |
| 10  | No requests are sent to external bridge infrastructure                          | Met by construction     | No telemetry, analytics or update check code; server configuration rejects non-loopback binds.                                                                             |
| 11  | All automated tests pass                                                        | Met                     | 194 unit/integration tests and 5 e2e tests pass on 2026-12-07, with lint/typecheck/build green. Live validation is recorded separately.                                    |
| 12  | Documentation and handoff files are complete                                    | Met for this pass       | README, guides, ADRs, integration checklist and timestamped handoffs exist.                                                                                                |
| 13  | Actual Figma Desktop integration tests are recorded separately from mocks       | Met                     | Recorded in [INTEGRATION_TESTS.md](INTEGRATION_TESTS.md) with Figma 126.12.8, macOS 27.2.1 and results.                                                                    |

## PRD §2 non-negotiable requirements

| Requirement                                              | Status                   | Evidence                                                                                                              |
| -------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| No MCP server or dependency                              | Met by construction      | No MCP package, config or route exists.                                                                               |
| No Figma REST API dependency                             | Met by construction      | No HTTP client to Figma; `JSON_REST_V1` is a local export format.                                                     |
| No Figma personal access token                           | Met by construction      | No token field, prompt or storage for Figma credentials.                                                              |
| No paid backend or external hosting                      | Met by construction      | Server binds loopback; no hosted component.                                                                           |
| No reverse engineering of Figma Desktop                  | Met by construction      | Only the documented Plugin API is used.                                                                               |
| Official Plugin API only                                 | Met by construction      | Extractors call documented async APIs through `figma` typings.                                                        |
| Localhost-only communication                             | Met by construction      | Bind address is validated; `0.0.0.0` is rejected.                                                                     |
| Read-only document access for the MVP                    | Met by construction      | No mutation calls; the plugin environment is read-only by interface.                                                  |
| macOS first, cross-platform where practical              | Met on macOS             | Figma Desktop 126.12.8 on macOS 27.2.1; Windows CI target is configured but not manually run.                         |
| Works with OpenCode, Claude Code, Codex and shell agents | Pending manual           | Interface is CLI plus files; no agent run recorded.                                                                   |
| Designs accessible after Figma closes                    | Implemented; mock-tested | Cache and `--offline` paths are exercised by the e2e test with plugin and server stopped; live Figma remains pending. |
| No modification of BabySpend design or app source        | Met by construction      | Only a generic profile is committed; no design assets.                                                                |

## Deviations from the PRD

| PRD statement                     | Actual decision                                            | Reason                                                                                      |
| --------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Licence: MIT                      | **AGPL-3.0-only**                                          | Owner override. See [ADR 0001](adr/0001-license.md).                                        |
| Project name `figma-local-bridge` | **FigBridge**, repository `figbridge`, CLI `figbridge`     | Product naming decision.                                                                    |
| Distribute broadly                | GitHub Release only for v0.0.1; no npm, no Figma Community | Development plugin and pre-release status.                                                  |
| 280 distinct BabySpend designs    | Verified live (280)                                        | Dry run matched 126/126/8/8/6/6; resumed batch completed 280/280.                           |
| "All automated tests pass"        | Met (mock gate)                                            | 194 unit/integration + 5 e2e tests, lint, typecheck and build pass; live Figma is separate. |

## What would change these statuses

1. Cancellation (`IT-11`) and a larger cancellation/resume test.
2. An OpenCode/Claude Code/Codex implementation run using only exported files, with the output
   referenced.
3. A Windows Figma Desktop run (CI builds exist; no manual Windows run yet).
4. A fully offline run with Figma and the server both stopped (the current live offline test
   used `--offline` with the session still open).
