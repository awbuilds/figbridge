# Agent integration example

FigBridge is intentionally agent-agnostic. Any agent that can run shell commands and read
local files can use it: OpenCode, Claude Code, Codex, Cursor or a plain script.

1. Start and pair the bridge.
2. Export the screen(s) the agent needs.
3. Let the agent read `design.json`, `spec.md`, `metadata.json` and `assets/`.
4. Inspect the PNG visually when the model supports images.

Copy `AGENTS.md` into your project, or copy only the block inside it. See
[`docs/OPENCODE.md`](../../docs/OPENCODE.md) for the full walkthrough.

There is no MCP server, no API key and no network listener other than
`127.0.0.1:3846`.
