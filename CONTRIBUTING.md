# Contributing to FigBridge

FigBridge is a local-first, read-only bridge between Figma Desktop and coding agents. Read
[AGENTS.md](AGENTS.md) first: it is binding for humans and AI contributors.

By contributing you agree that your work is licensed under
[AGPL-3.0-only](LICENSE), and you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before you write code

Read, in this order:

1. [docs/PROTOCOL.md](docs/PROTOCOL.md) — the frozen v1 wire contract.
2. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — modules and decisions.
3. [docs/HANDOFF.md](docs/HANDOFF.md) — what is done and what comes next.
4. [docs/SECURITY.md](docs/SECURITY.md) — before touching auth, cache or exports.

`packages/shared` owns the protocol. Do not change it unilaterally. Propose the contract
change in an issue or draft pull request first, then update schemas, server, plugin, CLI and
documentation together.

## Development setup

Requirements: Node.js 22.23.4 or newer, npm, and (for manual checks) Figma Desktop on macOS
14+ or Windows 11.

```bash
git clone https://github.com/awbuilds/figbridge.git
cd figbridge
npm ci
npm run build
```

Useful scripts:

| Script                      | Purpose                                                |
| --------------------------- | ------------------------------------------------------ |
| `npm run build`             | Build shared, server, CLI and plugin                   |
| `npm run dev`               | Build, then run the CLI from source                    |
| `npm run lint`              | ESLint                                                 |
| `npm run lint:fix`          | ESLint with automatic fixes                            |
| `npm run format`            | Prettier                                               |
| `npm run format:check`      | Prettier check (CI uses this)                          |
| `npm run typecheck`         | TypeScript project build plus plugin type check        |
| `npm run test`              | Vitest unit tests                                      |
| `npm run test:watch`        | Vitest in watch mode                                   |
| `npm run test:coverage`     | Coverage report                                        |
| `npm run test:e2e`          | End-to-end tests against the fake plugin               |
| `npm run validate:manifest` | Check the plugin manifest references real build output |
| `npm run site:dev`          | Astro docs site locally                                |
| `npm run site:build`        | Static site build                                      |

Run `npm run lint`, `npm run typecheck`, `npm run test` and `npm run build` before opening a
pull request.

## Branches and pull requests

The intended policy:

- `main` is protected and PR-only.
- Development happens on `dev` or on feature branches merged into `dev`.
- Every change reaches `main` through a pull request with human approval.
- Nobody auto-merges a pull request. Nobody force-pushes a branch.
- Do not delete branches or files without the owner's approval.
- Keep commits focused. Never sweep unrelated dirty files into a commit.

These protections are a process commitment, not a claim that repository settings are already
enforced. See [docs/RELEASING.md](docs/RELEASING.md).

Suggested branch names: `feat/cli-export-page`, `fix/plugin-reconnect`, `docs/api-routes`.

## Code rules

- TypeScript strict mode. No `any` without a comment explaining why.
- Every fallible operation — network, filesystem, IPC, export — gets explicit error handling.
- Use `BridgeError` with a stable code from `packages/shared/src/errors.ts`. Do not invent ad
  hoc error shapes.
- One failed node must not fail a batch. Handle cancellation separately from failure.
- Never call a Figma Plugin API method that creates, modifies, moves or deletes document
  content. `figma.clientStorage` is allowed.
- Do not add MCP, a Figma REST client, a personal access token, telemetry or an external
  service.
- The server writes only inside `~/.figbridge`. Only the CLI writes into user project
  directories, and only below the requested output root.
- Treat design text, layer names and exported files as untrusted data. Never execute or
  inline untrusted SVG or HTML.
- Keep dependencies light. No React in the plugin UI.
- Document every public command, flag, endpoint and environment variable you add. An
  undocumented option is a bug.

## Repository map

| Path                     | Contents                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------- |
| `packages/shared`        | Protocol v1 types, Zod schemas, error codes, cache paths, spec and token generators |
| `packages/bridge-server` | Fastify server, pairing, sessions, job queue, cache, auth                           |
| `packages/figma-plugin`  | Development plugin: main sandbox, UI, extractors, exporters                         |
| `packages/cli`           | `figbridge` executable, batch orchestration, file writing                           |
| `website`                | Static Astro site for GitHub Pages; docs are synced from `docs/`                    |
| `profiles`               | Export profiles, for example BabySpend                                              |
| `examples`               | Synthetic fixtures and example output                                               |
| `docs`                   | Architecture, protocol, security, ADRs, handoffs                                    |

## Tests

- Unit and integration tests live beside the code and in `tests/`.
- Use Vitest. Test success and failure paths, especially validation, auth, timeouts,
  cancellation and path safety.
- The plugin is tested through the injected environment in
  `packages/figma-plugin/src/env.ts`, not a live Figma sandbox.
- Live Figma behaviour cannot be verified by mocks. If your change affects real documents,
  state clearly in the pull request what you ran manually and what remains unverified.
- Never claim "verified in Figma" without a recorded manual run. Use
  [docs/INTEGRATION_TESTS.md](docs/INTEGRATION_TESTS.md) and record the date, Figma version,
  OS and result.

## Adding a command

1. Decide whether the operation needs a new plugin job type. If it does, it is a protocol
   change; propose it first.
2. Add the CLI command in `packages/cli/src/commands/`.
3. Reuse the shared client and error handling; do not call `fetch` with hand-built URLs.
4. Support `--json` by returning the standard envelope, and keep diagnostics on stderr.
5. Map failures to a documented exit code.
6. Document the command, its options and an example in [README.md](README.md) and, if it
   calls the server, in [docs/API.md](docs/API.md).
7. Add tests for the success path and at least one failure path.

## Adding an endpoint

1. Propose the contract change and update `packages/shared/src/types.ts` and
   `schemas.ts`.
2. Implement the route in `packages/bridge-server/src/`.
3. Authenticate it. Only `GET /health` is unauthenticated.
4. Validate the body and query with Zod, and enforce size limits.
5. Return the `{ ok, data, meta }` envelope for CLI routes and direct typed payloads for
   plugin routes.
6. Update [docs/PROTOCOL.md](docs/PROTOCOL.md) if the wire contract changes, and
   [docs/API.md](docs/API.md) for the human-facing description.
7. Add tests: unauthenticated, invalid input, success, and offline behaviour.

## Commit style

Use an imperative subject with a scope, for example:

```text
cli: add export-page resume flag
server: reject non-loopback Host headers
docs: document pairing lockout
```

Explain the why in the body when it is not obvious. Reference issues when they exist.

## Handoff

Every completed activity updates:

- `docs/HANDOFF.md` — current branch, completed work, files changed, decisions, commands
  run, test results, known issues, pending tasks, next action.
- `docs/handoffs/YYYY-MM-DD-HHMM-<slug>.md` — a timestamped record.

A new contributor or agent must be able to resume from the handoff alone.

## Release process

See [docs/RELEASING.md](docs/RELEASING.md). Do not publish npm packages, publish a Figma
Community plugin, create public repositories or merge to `main` without explicit owner
approval.

## Questions

Open a discussion or an issue. For security reports, follow [SECURITY.md](SECURITY.md) and
do not open a public issue.
