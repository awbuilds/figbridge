# ADR 0006: No MCP server and no Figma REST API

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

The common ways to give an agent design access are an MCP server, the Figma REST API with a
personal access token, or a hosted service. Each adds surface area: a tool schema to maintain,
a long-lived credential with broad scope, and a network path for design data. The PRD forbids
all three. Figma's Plugin API already exposes the open document to a local plugin.

## Decision

FigBridge provides neither an MCP server nor a REST client.

- The agent runs the `figbridge` CLI and reads files.
- The plugin reads the document through the documented Plugin API.
- `JSON_REST_V1` is used only as a local export format; it is not a call to `api.figma.com`.
- No personal access token is requested, stored or supported.
- No FigBridge-hosted service exists.

## Consequences

- No MCP configuration, no tool discovery, no per-editor integration work. Any agent with a
  shell works, including ones that do not support MCP.
- The interface is stable in a different way: commands, exit codes and file formats, not a
  JSON schema negotiated at runtime.
- The agent must be allowed to run commands and read files. That is a real permission
  decision, documented in the agent integration guide.
- Some capabilities of the REST API (for example, reading files you have not opened) are
  unavailable by design. The plugin only sees the open document.
- Anyone proposing an MCP wrapper must explain how it avoids a second network surface and a
  schema that can drift from the CLI.
