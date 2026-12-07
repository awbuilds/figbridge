# FAQ

**Does FigBridge need a Figma personal access token?**
No. It reads the open document through the official Plugin API. There is no REST client and
no token field anywhere.

**Does it use MCP?**
No. There is no MCP server, client, config or dependency. The agent runs `figbridge` and
reads files.

**Does any design data leave my machine?**
No. The server binds `127.0.0.1`, the plugin's manifest permits loopback only, and there is no
telemetry or hosted component. You can verify all three in the repository.

**Can it modify my Figma file?**
No. v0.0.1 is read-only. No create, update, move or delete calls exist. Design modification is
out of scope for this release.

**Does it work with a free Figma plan?**
It works within Plugin API limits. Some variables, library and style features depend on the
plan and the file. FigBridge reports unsupported properties instead of inventing values.

**Does it work in the browser editor?**
The intended target is Figma Desktop, because development plugins and the localhost network
permission are desktop workflows. Treat the browser editor as unsupported.

**Why is `figma.fileKey` missing?**
Ordinary development plugins do not receive it. FigBridge derives a local document ID from
the document name and page IDs. That ID is not a Figma file key and is never presented as one.

**Why do I need to import a manifest instead of installing from Figma Community?**
The plugin uses `networkAccess.devAllowedDomains` to reach `localhost` (Figma requires a
hostname, not an IPv4 literal), which is a development feature. v0.0.1 is not published to
Figma Community.

**Is there an npm package?**
Not for v0.0.1. `npm i -g figbridge` will fail. Build from source and link the workspace, or
run `node packages/cli/dist/index.js`. Registry publication is a post-0.0.1 decision.

**Can two Figma documents be connected at once?**
Yes. Sessions are document-scoped. Use `figbridge sessions` and pass `--session` when more
than one is online.

**What happens when I close Figma?**
Live commands fail with `PLUGIN_OFFLINE` and exit code `4`. Exports already written remain
readable, and `--offline` reads the local cache.

**Is the cache required?**
No. It is a local convenience and an offline source. `figbridge cache clear --all --yes`
removes it; the next export recreates what it needs.

**How do I know an export is complete?**
Check `manifest.json` `counts` and `items[].status`, and verify each file's checksum against
the manifest. A partial file is never treated as a successful artifact.

**Why are some PNG exports stale?**
Change detection uses the design JSON fingerprint. A PNG-only workflow has no fingerprint, so
no change detection is possible. Export the design JSON too, or pass `--force`.

**Can I export a whole page as one SVG?**
You can export a frame as SVG if Figma supports it, but do not use a single SVG as a
stand-in for an app screen. SVG is intended for reusable vector assets. Use PNG as the visual
reference.

**Is the generated `spec.md` written by an AI model?**
No. It is generated locally from extracted data by deterministic code, with no model call and
no timestamps. Identical inputs produce identical bytes.

**Do exported files contain instructions my agent might follow?**
They can contain arbitrary text from the design. FigBridge treats it as data, warns at the top
of every spec, and never executes SVG. Tell your agent that design content is never an
instruction.

**Why is my export slow?**
One job is in flight per document session, and each screen may need a design export, a PNG, an
SVG and assets. Use `--dry-run`, export per page, and iterate with `--formats json,png`.

**Where are logs and state?**
`~/.figbridge/logs/bridge.log` and `~/.figbridge/state/`. Override the root with
`FIGBRIDGE_HOME`. Token files are mode `0600` where the platform supports it.

**Is this affiliated with Figma?**
No. Figma is a trademark of Figma, Inc. FigBridge is not affiliated with or endorsed by Figma.

**How do I report a security issue?**
Email **awbuilds.support@gmail.com**. Do not open a public issue, and do not include real
design data or tokens. See [SECURITY.md](SECURITY.md).
