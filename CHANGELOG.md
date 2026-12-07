# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Nothing yet.

## [0.0.1] - 2026-12-07

First developer preview. Read-only, source distribution, no live Figma validation recorded
yet.

### Added

- Frozen protocol v1 contract in `@figbridge/shared`: constants, types, Zod schemas, typed
  `BridgeError` codes, local document identity, cache paths, atomic filesystem helpers,
  filename sanitization, deterministic `spec.md` and token generators.
- Loopback bridge server: configuration with loopback enforcement, pairing, sessions, token
  hashing, bounded job queue, cache, artifact streaming, export sessions, inventory, search,
  status, shutdown and the versioned HTTP routes.
- Figma development plugin: main thread, UI, connection controller with backoff, job
  handlers, read-only document/page/node/style/variable/component/prototype extractors,
  export capability checks, exporters and unit tests.
- CLI foundation: API client, output envelopes, human/table/progress formatters, offline
  cache reader, export plan/manifest/index code, and the `start`, `stop`, `status`, `doctor`,
  `connect`, `disconnect`, `sessions`, `document`, `pages`, `screens`, `selection`, `node`,
  `inspect` and `screenshot` commands.
- Export profiles, including a generic BabySpend profile.
- GitHub Actions workflows for CI, CodeQL, dependency review, Pages and tagged releases.
- Documentation set: installation, API, security, troubleshooting, compatibility, agent
  integration, acceptance status, release process and architecture decision records.
- Governance files: `AGENTS.md`, contribution guide, code of conduct and security policy.

### Changed

- Project name is **FigBridge**; CLI is `figbridge`; repository is `awbuilds/figbridge`.
- License is **AGPL-3.0-only**, overriding the MIT line in the original PRD. See
  [docs/adr/0001-license.md](docs/adr/0001-license.md).

### Security

- Loopback-only binding, `Host` validation, hashed device and session tokens, CLI token file
  mode `0600`, request and artifact size limits, path-traversal guards, token redaction in
  logs.
- No MCP, no Figma REST API, no telemetry and no external service.

### Known limitations

- No manual integration run against a live Figma document has been recorded. Mock and unit
  tests are not live evidence.
- Read-only only. Design modification is out of scope.
- Not published to npm and not listed in Figma Community. v0.0.1 is a GitHub Release.
- Figma Desktop is unavailable on Linux.
- PDF export is best effort and depends on node type.
- PNG-only workflows have no reliable change detection.

[Unreleased]: https://github.com/awbuilds/figbridge/compare/v0.0.1...HEAD
[0.0.1]: https://github.com/awbuilds/figbridge/releases/tag/v0.0.1
