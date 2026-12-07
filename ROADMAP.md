# Roadmap

FigBridge is a developer preview. The roadmap is intentionally short and honest; items move
only when they are implemented and verified.

## v0.0.1 — developer preview (current)

- Local bridge server, authenticated development plugin, and `figbridge` CLI.
- Read-only document, page, screen, node, style, variable, component and prototype reads.
- JSON_REST_V1, PNG, JPG, SVG and best-effort PDF exports.
- Deterministic `spec.md`, design tokens, export manifests, batch resume/cancel and offline
  cache reads.
- GitHub release artifacts (plugin zip), GitHub Pages site, CI, CodeQL and Dependabot.

## After v0.0.1

- Complete and record the live Figma Desktop integration checklist across macOS and Windows.
- Validate a large real file end to end (including the BabySpend export profile) and publish
  the measured results.
- Publish the CLI packages to npm if and when the owner approves registry publication.
- Cross-platform hardening for Windows paths, permissions and PowerShell guidance.
- Additional export profiles and agent recipes contributed by the community.

## Explicitly not planned

- MCP server/client integration.
- Figma REST API or personal access token dependencies.
- A hosted or paid backend.
- Figma document write access in the read-only 1.x line.
- Figma Community publication of a localhost development plugin.

Have a proposal that fits the constraints? Open a feature request using the template.
