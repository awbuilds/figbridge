# ADR 0004: The server writes only its cache; the CLI writes project files

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

Exports must end up in a user's project directory. One option is for the server to write
wherever the CLI asks. That would make the server a general file-writer driven by
authenticated requests, and a path-traversal bug would become an arbitrary write. The PRD
also forbids arbitrary file access requested by the plugin.

## Decision

- The bridge server writes only inside `~/.figbridge` (state, cache, logs, PID file).
- The CLI downloads artifacts over authenticated HTTP and writes them below the `--output`
  root the user supplied.
- The server stores artifacts content-addressed by SHA-256 and exposes export sessions and
  artifact routes. It never receives a destination path from the plugin.
- Atomic writes (temporary file, fsync, rename) are used on both sides.

## Consequences

- A compromised or buggy plugin cannot write into the user's project. The worst it can do is
  fill the cache, which is size- and retention-limited.
- Path safety lives in one place for project writes: the CLI, which also owns filename
  sanitisation, duplicate-name handling and manifests.
- Data crosses the loopback boundary twice (plugin to server, server to CLI). On a local
  machine the cost is acceptable and the boundary is explicit.
- The CLI must handle partial downloads and resume; that logic is CLI-owned.
- A future "server writes directly" optimisation would reopen the arbitrary-write threat and
  requires a new ADR.
