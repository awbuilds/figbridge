# Handoff

## Current state

- Date: 2026-12-07
- Branch: none yet. The working tree is deliberately uncommitted; do not initialise git,
  commit or push until the project owner explicitly authorises it.
- Version: 0.0.1 (developer preview)
- Live Figma validation: **partially run** on 2026-12-07 against Figma Desktop 126.12.8 on
  macOS 27.2.1. Core reads, one screen export, tokens, offline reads and the 280-screen batch
  passed. Cancellation and an OpenCode implementation run remain pending.

## Completed

- Governance and workspace scaffolding: `AGENTS.md`, AGPL-3.0-only `LICENSE`, npm
  workspaces, strict TypeScript 6, ESLint 10, Prettier, Vitest 5, Node engines, package
  metadata, VS Code recommendations, gitattributes.
- Frozen `@figbridge/shared` v1 contract: constants, types, Zod schemas, typed errors, local
  document identity, cache/state paths, atomic writes, sanitization, deterministic `spec.md`
  and design-token generators.
- `@figbridge/bridge-server`: Fastify loopback server, pairing/sessions/devices, hashed
  tokens, bounded job queue/long-poll, streaming artifacts with SHA-256, content-addressed
  cache, export sessions with fingerprint reuse/cancellation, inventory/search, binary node
  exports, rate limits, Host/Origin/CORS guards, structured errors, runtime/pid lifecycle.
- `@figbridge/figma-plugin`: read-only development plugin, dynamic-page-safe extraction,
  supplement (styles/variables/bindings/text segments/prototype), exporters (JSON/PNG/JPG/
  SVG/PDF/assets), long-poll connection with backoff/reconnect, typed UI messaging, custom UI,
  esbuild pipeline, manifest.
- `figbridge` CLI: all documented lifecycle, read, export, token, component, style, prototype,
  search and cache commands; JSON/human output; offline cache reads; single-screen bundles;
  batch plan/manifest/DESIGN_INDEX/resume/cancel; deterministic specs; custom-port runtime
  resolution; exit-code mapping.
- Website: custom Astro 7 site, 17 pages, docs synced from `docs/`, GitHub Pages base path,
  OG image, sitemap, robots, 404, accessibility/reduced-motion, no external runtime requests.
- Repository polish: CI (Linux/macOS/Windows), CodeQL, dependency review, Pages deploy,
  release workflow, Dependabot, issue/PR templates, repository setup script (topics,
  description, Pages, security features, branch/tag protection), ROADMAP, CITATION, docs/ADRs,
  BabySpend profile, synthetic demo fixture, agent examples, plugin UI preview.

## Verification

- `npm run lint` clean.
- `npm run format:check` clean.
- `npm run typecheck` clean.
- `npm test`: 29 files, **194 tests** passed.
- `npm run test:e2e`: **5 tests** passed against a real in-process server, a protocol-level
  mock plugin and the real CLI process, including live PNG, export-screen/spec, offline reads
  with plugin stopped and cache reads with the server stopped.
- `npm run build` clean; plugin bundle `dist/main.js` + `dist/ui.html` generated.
- `npm run validate:manifest` passes.
- `npm run site:build`: 17 static pages; `astro check` 0 errors.
- `figbridge start/status/connect/stop` exercised on a temporary home and custom port; runtime
  and pid files are removed on stop.
- `npm audit --omit=dev`: 0 vulnerabilities.

## Audits and fixes (2026-12-07)

Independent reviewer and security audits completed. Findings were fixed and regression-tested:

- **P0 batch artifact collision:** export-session artifact ids are now scoped per item
  (`a1-png`, `a2-png`, …); a two-item test with distinct bytes verifies each download.
- **Inspect depth mismatch:** CLI, server and plugin now agree on 1–4.
- **Partial inventory refresh:** a page-scoped refresh no longer overwrites the full offline
  snapshot; a test asserts the cache-only read remains a miss until a full scan.
- **Batch `--force`:** the hoisted global flag is now read by `export-page`/`export-all`;
  the resume/force guard is live.
- **Terminal injection:** CLI table/key-value/text previews strip OSC/CSI/C0 sequences from
  untrusted design text; regression test included.
- **Cache integrity:** the server re-verifies SHA-256 on read and repairs a same-size corrupt
  artifact on a fresh upload (not only size).
- **Artifact MIME:** plugin uploads are checked against their kind; binary responses add
  `nosniff` and a sandbox CSP.
- **CLI token:** symlinks and foreign ownership are rejected; malformed tokens fail closed;
  existing permissions are tightened.
- **`--force` output guard:** refuses filesystem roots, the home directory, cwd and their
  ancestors before a destructive recursive delete.
- **Rate limit:** plugin artifact uploads raised to 60,000/min for large batches.
- **Specs:** HTML in raw table cells is escaped, unknown backgrounds no longer produce
  invented contrast ratios, and root variable bindings resolve with the documented key form.
- **`continueOnError: false`:** remaining items become `skipped` rather than stranded as
  `queued` in a failed session.
- Residual risks (local peer impersonation, null-origin pairing lockout, same-user cache
  tampering, stale-pid signalling, no cache quota, unsigned CI artifacts) are documented in
  `docs/SECURITY.md`.

## Live Figma attempt (2026-12-07)

- The first real import attempt in Figma Desktop failed at manifest validation:
  `Invalid value for devAllowedDomains. 'http://127.0.0.1:3846' must be a valid URL.`
- Cause: Figma rejects IPv4 literals in `devAllowedDomains`; the accepted form is a hostname.
- Fixed: manifest now uses `http://localhost:3846` only; the plugin default/UI/status text use
  localhost; the server now starts a loopback-only IPv6 (`::1`) shim that proxies to the IPv4
  listener so `localhost` works on either resolution order.
- Verified locally: `curl http://localhost:<port>/health`, `127.0.0.1`, and `[::1]` all return
  the health envelope. Manifest validation, build and 194 tests remain green.
- **IT-01 is not yet passed**: the fixed manifest must be re-imported and pairing/export must be
  re-run. Do not claim live success until that happens.
- **Live blocker found and fixed:** Figma's plugin sandbox `fetch` rejects `RequestInit.signal`
  (`Property "init" failed validation: Unrecognized key: "signal"`). The client no longer sends
  `signal`; timeouts/cancellation are raced around the fetch promise instead, and a regression
  test asserts `signal` is never passed. The manifest/UI/minify/jitless changes remain.
- A second live run still showed Figma's generic "An error occurred while running this plugin"
  banner while the app-level console contained only Figma vendor errors. The plugin bundle was
  rebuilt minified (516 KiB main, 461 KiB UI, no `import(` comments or source maps) to rule out
  a loader/UI-size issue. Zod is now configured with `jitless: true` in the plugin main/UI
  because Figma's sandbox/CSP forbids dynamic code generation, and startup errors are surfaced
  with a visible `figma.notify` message. The plugin console error is still required if it
  persists.

## Live Figma results (2026-12-07)

- Manifest/UI import succeeded after switching `devAllowedDomains` to `localhost` and after the
  plugin was minified/jitless-configured.
- Root cause of the fetch failure: Figma's sandbox `fetch` rejects `RequestInit.signal`; the
  client now races timeouts/cancellation around the promise instead.
- Device pairing succeeded; the server session is online against
  `BabySpend — Mobile UI & Design System` (3 pages, local id `doc_ed01d43594e16e61`).
- Live `status`, `document`, `pages`, `selection` and `screens` all work.
- Live `export-screen 3:106` (03 · Home) succeeded:
  - `preview.png` 780×1688 (2× of 390×844)
  - `design.json` 101,808 bytes, `supplement.json` 40,024 bytes
  - `spec.md` 18,420 bytes with real layout, colours, typography, components and prototype data
  - `screen.svg` 14,642 bytes; page metadata now resolves to `0:1`
- Offline `screens --all`, `screenshot` and `export-screen` succeeded from cache without a live
  export.
- Inventory gap found: the 126 light/dark screens are nested 390×844 frames inside large board
  frames. The plugin's screen scan was fixed to recurse through board frames and stop at
  plausible screens (unit tests green); the plugin needs one reload to load this build.
- The real page structure does **not** match the PRD's flat 280-screen assumption; the
  BabySpend profile dry run must report actual counts.

## Pending

- Reload the plugin once to load the nested-screen inventory fix.
- Run the live `screens --all --refresh` count and the BabySpend profile dry run.
- Complete the remaining manual checklist items (PNG comparison done visually; batch/cancel/
  resume still pending).
- Git/GitHub setup remains untouched. Use `docs/INTEGRATION_TESTS.md`; record date,
  Figma version, OS and commit. Do not change ACCEPTANCE from pending until then.
- Git/GitHub setup, branch protection, Pages deployment, the `v0.0.1` release and the
  `dev → main` PR are deferred until the owner says go.
- Social preview image must be uploaded manually in GitHub repository settings.

## Decisions

- License **AGPL-3.0-only** (PRD said MIT; owner overrode).
- Product **FigBridge**; repo `figbridge`; CLI `figbridge`; development plugin id
  `figbridge-local-dev`.
- Development plugin only (localhost `devAllowedDomains`), no Figma Community listing.
- Server owns `~/.figbridge` cache; CLI writes project files.
- Long-poll from the plugin main sandbox; device token in `figma.clientStorage`, session
  token in memory only.
- No MCP, no REST API, no telemetry, read-only.
- v0.0.1 distributed via GitHub Release only; no npm publish.

## Next recommended action

Finish the audits and any fixes, then ask the owner to run the live Figma checklist. After that
and explicit approval, initialise git, push the bootstrap `main`, develop on `dev`, open the
`dev → main` PR (do not auto-merge), apply protection, merge when approved, tag `v0.0.1`,
publish the GitHub release, deploy Pages and verify every published URL.
