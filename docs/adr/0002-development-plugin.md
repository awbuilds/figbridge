# ADR 0002: Ship a development plugin, not a Community plugin

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

The plugin must reach `http://127.0.0.1:3846`. Figma's manifest has two network modes:
`allowedDomains` for published plugins and `devAllowedDomains`, which is honoured only for
plugins imported from a local manifest as development plugins. A Community listing would
require a different distribution and review model, and would not grant localhost access by
default. The PRD also requires no publication without explicit approval.

## Decision

The Figma plugin ships as a **development plugin** imported from
`packages/figma-plugin/manifest.json`. v0.0.1 is distributed as source and a release zip.

The manifest declares:

- `documentAccess: "dynamic-page"`
- `networkAccess.allowedDomains: ["none"]`
- `networkAccess.devAllowedDomains: ["http://localhost:3846"]` (Figma rejects IPv4
  literals; the server also listens on `::1` for this hostname)

## Consequences

- Users must build the plugin and import the manifest themselves. That is an extra step, and
  it is documented in the installation guide.
- Figma caches development manifests. Changing the port or the entry files requires
  re-importing, not just restarting the plugin.
- The plugin has no Figma Community listing, no version review and no automatic updates.
  Users get updates by pulling the repository or downloading a release.
- The localhost allowlist is pinned to port 3846. A custom port needs a manifest edit and a
  re-import; the documentation repeats this in several places.
- Publishing to Community later is a product decision that needs a new network model and a
  security review, not a manifest flag flip.
