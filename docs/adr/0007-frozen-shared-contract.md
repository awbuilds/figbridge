# ADR 0007: Freeze the shared protocol before parallel implementation

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

Plugin, server and CLI are separate packages that must agree on job shapes, artifacts,
envelopes, limits and error codes. They were implemented in parallel, partly by different
agents. Without a fixed contract, each package invents slightly different field names and
failure semantics, and integration becomes guesswork.

## Decision

- `packages/shared` owns protocol v1: constants, types, Zod schemas and error codes.
- The contract is frozen for v0.0.1. Changes require an explicit proposal, a version bump if
  breaking, and coordinated updates.
- The plugin, server and CLI import the same schemas and validate at their boundaries.
- `docs/PROTOCOL.md` explains the contract; if it disagrees with the code, the shared package
  wins and the document is fixed.
- Wire changes are negotiated with `protocolVersion`; a mismatch fails with
  `PROTOCOL_MISMATCH` and an actionable message.

## Consequences

- Parallel work is safe: three implementations can be written against one source of truth.
- A change to a job payload touches shared types, schemas, server routes, plugin handlers,
  CLI, protocol docs and tests. That is intentional friction.
- The shared package has no runtime dependency on Fastify, Figma or Commander, so it can be
  unit-tested and reused.
- Freezing early means some v0.0.1 shapes are more general than the current implementation
  needs. That is cheaper than a breaking change after release.
- Adding a field is additive and allowed; removing or renaming one requires a protocol
  decision.
