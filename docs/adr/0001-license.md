# ADR 0001: License is AGPL-3.0-only

- **Status:** Accepted
- **Date:** 2026-12-07
- **Supersedes:** PRD §4 license line (MIT)

## Context

The PRD specified MIT. The project owner overrode that decision before implementation. The
project is a developer tool that other tools and possibly hosted services may build on, and
the owner wants modifications that are offered to users over a network to remain open. The
repository already carries the full AGPL-3.0 text in `LICENSE`, and every package declares
`"license": "AGPL-3.0-only"`.

## Decision

FigBridge is licensed under **AGPL-3.0-only**, copyright 2026 AW Builds.

- SPDX identifier: `AGPL-3.0-only`.
- No "or later" clause; the version is fixed.
- `LICENSE` holds the unmodified AGPL-3.0 text.
- Package manifests, citation metadata and release notes state the same identifier.
- Contributions are accepted under the same license; there is no CLA.

## Consequences

- The project is copyleft. Anyone distributing a modified FigBridge must provide the
  corresponding source under the AGPL.
- Section 13 applies to network use: a modified version offered to remote users must offer
  them its source. This matters for anyone wrapping the bridge in a hosted service.
- Some organisations forbid AGPL dependencies. They cannot vendor FigBridge into a
  proprietary product without complying, which is the intended effect.
- The README, changelog and this ADR record the deviation from the PRD so nobody "restores"
  MIT by mistake.
- Documentation and configuration examples in this repository are covered by the same
  license unless a file says otherwise.
