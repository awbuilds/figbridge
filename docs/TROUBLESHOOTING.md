# Troubleshooting

Start with the built-in checks:

```bash
figbridge doctor
figbridge doctor --verbose
```

`doctor` reports the Node version, server reachability, port availability, token file
permissions, plugin manifest references, session state, cache health and the effective
`FIGBRIDGE_HOME`. Include its output in a bug report after redacting local paths.

## Quick error reference

| Error code                                | Likely cause                                                        | First fix                                                  |
| ----------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- |
| `SERVER_UNAVAILABLE`                      | Server not running or shutting down                                 | `figbridge start`, then `figbridge status`                 |
| `PLUGIN_OFFLINE`                          | Figma or the plugin is not connected                                | Open Figma, run the plugin, check `figbridge sessions`     |
| `OFFLINE`                                 | `--offline` was used and the cache has nothing                      | Run the command live once, or drop `--offline`             |
| `UNAUTHORIZED`                            | Wrong or missing CLI token                                          | `figbridge doctor`; restart the server to regenerate state |
| `SESSION_REVOKED` / `DEVICE_REVOKED`      | Device was disconnected                                             | Run `figbridge connect` and pair again                     |
| `PAIRING_CODE_INVALID`                    | Wrong code, locked after five attempts, or a newer code was created | `figbridge connect` for a fresh code                       |
| `PAIRING_CODE_EXPIRED`                    | Code older than 10 minutes                                          | `figbridge connect` again                                  |
| `FORBIDDEN`                               | `Host`/`Origin` rejected, or non-loopback bind attempted            | Use `127.0.0.1`, no proxy or tunnel                        |
| `PROTOCOL_MISMATCH`                       | Plugin and server versions differ                                   | Rebuild and re-import the plugin from the same checkout    |
| `NODE_NOT_FOUND`                          | Node ID is not in the connected document                            | `figbridge screens` or `figbridge search`                  |
| `UNSUPPORTED_NODE` / `UNSUPPORTED_FORMAT` | Figma cannot export that node in that format                        | Try another node, or PNG/SVG instead of PDF                |
| `JOB_TIMEOUT`                             | Figma did not finish within the deadline                            | Retry; reduce batch concurrency; export a smaller subtree  |
| `QUEUE_FULL`                              | More than 256 jobs queued                                           | Wait, then retry with `--resume`                           |
| `CACHE_MISS`                              | No artifact for that request and settings                           | Export live, or drop `--offline`                           |
| `CACHE_CORRUPT`                           | Artifact or index checksum mismatch                                 | `figbridge cache clear --all --yes`, then re-export        |
| `PATH_UNSAFE`                             | Output path escaped its root or contains a bad segment              | Choose a clean `--output` path inside the project          |
| `BODY_TOO_LARGE`                          | Request exceeded 1 MiB JSON or 32 MiB result                        | Reduce the payload; export in smaller batches              |
| `RATE_LIMITED`                            | Too many requests in a 60-second window                             | Pause and retry with backoff                               |
| `PORT_IN_USE`                             | Another process owns the port                                       | Stop it, or start on another port and update the manifest  |

Exit codes: `3` server unavailable, `4` plugin offline, `5` not found, `6` timeout, `7`
cancelled, `8` validation, `9` auth or pairing, `10` cache miss.

## The server

### `figbridge start` fails with `PORT_IN_USE`

Find the process using the port and stop it, or use another port:

```bash
lsof -nP -iTCP:3846 -sTCP:LISTEN
figbridge stop
```

If you change the port, the plugin cannot connect until you edit
`packages/figma-plugin/manifest.json` (`networkAccess.devAllowedDomains`) and re-import the
manifest. See [Changing the port](INSTALLATION.md#changing-the-port).

### `figbridge start` fails with `FORBIDDEN`

The requested bind address is not loopback. FigBridge refuses `0.0.0.0` and LAN addresses.
Use `--port` to change the port, not the host. If you are inside a container or VM, make
sure the loopback interface exists and that port forwarding is not exposing it publicly.

### The server exits immediately or leaves a stale PID

```bash
figbridge status
figbridge stop
figbridge start --foreground --log-level debug --pretty
```

Read `~/.figbridge/logs/bridge.log`. A corrupt `state/runtime.json` or an unreadable
`state/` directory usually shows up here. Fix permissions:

```bash
ls -ld ~/.figbridge ~/.figbridge/state
chmod 700 ~/.figbridge ~/.figbridge/state
chmod 600 ~/.figbridge/state/*.json ~/.figbridge/state/cli-token
```

### `status` reports a server but every command fails

Check the server URL:

```bash
echo "$FIGBRIDGE_SERVER_URL"
figbridge --server http://127.0.0.1:3846 status
```

A `--server` value pointing at `localhost` can resolve to `::1` on some systems. Prefer
`127.0.0.1`.

### Node version errors

FigBridge requires Node 22.23.4 or newer. Check the version the CLI actually runs under:

```bash
node --version
which node
figbridge --version
```

`npm run figbridge` uses the Node on your `PATH`. A version manager shell that initialises
after the editor or agent starts can select an older Node.

## The Figma plugin

### The plugin does not appear in the Development menu

1. Confirm `packages/figma-plugin/dist/main.js` and `dist/ui.html` exist. Run
   `npm run build:plugin` if not.
2. Confirm `npm run validate:manifest` passes.
3. Re-import `packages/figma-plugin/manifest.json` through **Plugins → Development → Import
   plugin from manifest…**
4. Restart Figma Desktop. Figma caches development manifests aggressively.

The plugin is named **FigBridge — Local** in the menu.

### The plugin shows "server unavailable" or cannot reach the bridge

- Is the server running? `figbridge status`.
- Is the port the same in the manifest and the server? The default is `3846` for both.
- Did you edit the manifest? Re-import it; editing the file on disk is not enough.
- Is something intercepting loopback, such as a corporate proxy or a VPN client with a
  local firewall? Test with `curl http://127.0.0.1:3846/health`.
- Figma must be allowed to make network requests to the declared development domain. The
  manifest allows `http://localhost:3846` only (Figma rejects IPv4 literals here).

### Content Security Policy or "network access denied" errors

Figma enforces `networkAccess` from the manifest. `allowedDomains: ["none"]` blocks
everything except `devAllowedDomains`, which are only honoured for development plugins.
Check that:

- The plugin was imported as a development plugin from the manifest.
- The plugin URL is `http://localhost:3846`, not `https://` and not an IPv4 literal such as
  `127.0.0.1`.
- You re-imported after changing the manifest.

There is no need to weaken Figma's security settings, and doing so is not supported.

### The plugin loads an old build

Development plugins load `dist/` files directly. Rebuild and reopen the plugin:

```bash
npm run build:plugin
```

Then close and reopen the plugin window in Figma. If the UI still looks stale, remove and
re-import the manifest.

## Pairing

### `figbridge connect` prints a code but the plugin rejects it

- The code is single-use. A second attempt with the same code fails.
- Creating a new code invalidates the old one. Use the code from the latest command.
- Codes expire after 10 minutes.
- Five failed attempts lock the code. Run `figbridge connect` again.
- Check that the plugin and CLI point at the same server (same port and host).

### "Pairing code invalid" after a server restart

Pairing codes are persisted as hashes, so a restart does not invalidate an unused code. A
new `figbridge connect` does. Run `figbridge connect` once and type that code immediately.

### The plugin reconnects without a code

That is expected. The plugin stores a device token in `figma.clientStorage` and calls
`connect`. Pairing is needed again only after `figbridge disconnect`, `DELETE /v1/devices`,
or removal of `~/.figbridge/state`.

### `SESSION_REVOKED` or `DEVICE_REVOKED`

The token was revoked. This happens after `figbridge disconnect`, `sessions revoke`, or a
state reset. Re-pair:

```bash
figbridge connect
```

In Figma, use the plugin's **Forget device** action, then pair with the new code.

## Sessions and offline behaviour

### `figbridge sessions` is empty

The plugin has not polled recently, or it is closed. Open the plugin window in Figma. A
session is `online` while it polls within 45 seconds, `stale` up to five minutes, then
`offline`.

### Several documents are connected

Commands use the single online session when exactly one exists. With multiple sessions,
pass one explicitly:

```bash
figbridge --session ses_... document
figbridge sessions
```

### Commands work in one terminal and fail with exit code `4` in another

The agent or editor may have started before the server, or may use a different
`FIGBRIDGE_HOME`. Compare:

```bash
echo "$FIGBRIDGE_HOME"
figbridge status
```

### `--offline` returns nothing

`--offline` never contacts Figma. If the cache has no artifact for that node, format and
settings, it returns `CACHE_MISS` or `OFFLINE`. Run the command once without `--offline`.

## Host, Origin and CORS

### `FORBIDDEN` from `curl`

Your request carried a `Host` header that is not a loopback host. Do not set `Host`
manually; use `http://127.0.0.1:3846/...`.

### A browser page on localhost cannot read responses

CLI routes intentionally emit no CORS headers. Browser JavaScript cannot read them. This is
a security property, not a bug. Use the CLI or a local script.

### A reverse proxy or tunnel breaks the bridge

Reverse proxies change `Host` and `Origin`, and expose a loopback service to a network.
FigBridge does not support either. Do not put it behind ngrok, Caddy, nginx or a container
port publish.

## Permissions and paths

### `EACCES` when starting the server

The server needs to create and write `~/.figbridge`. Check ownership and mode:

```bash
ls -ld ~/.figbridge
```

If the directory was created by `sudo` or another user, remove it (after
`figbridge disconnect`) or set `FIGBRIDGE_HOME` to a directory you own:

```bash
export FIGBRIDGE_HOME="$HOME/.local/state/figbridge"
figbridge start
```

### Export fails with a permission error

Choose an output directory you own and that exists:

```bash
mkdir -p ./designs
figbridge export-screen "3:106" --output ./designs/home
```

Do not export into `/`, a system directory, or a read-only volume.

### `PATH_UNSAFE`

The output path escaped the allowed root, or a profile category produced an unsafe segment.
Use a simple relative path such as `./designs`, and avoid `..` in `--output`.

## Cache

### `CACHE_CORRUPT` or unexpected stale data

```bash
figbridge cache status
figbridge cache clear --all --yes
```

Then export again. A single document can be cleared with
`figbridge cache clear --document doc_... --yes`.

### The cache grows without bound

```bash
figbridge cache status
figbridge cache clear --older-than 30 --yes
```

Cache entries are never uploaded anywhere. Deleting them costs a re-export, nothing more.

### Two checkouts share state

Both use `~/.figbridge` unless `FIGBRIDGE_HOME` is set. Use separate values for experiments:

```bash
FIGBRIDGE_HOME=/tmp/figbridge-test figbridge start --port 3847
```

Remember that a different port also requires a matching manifest for the plugin.

## Figma limits and unsupported data

### Variables are missing or incomplete

The Plugin API exposes variables and styles only where the file and plan permit. On Figma
Starter, some library, mode and style features are limited. FigBridge reports unsupported
properties in `unsupported` and in the spec's "Missing or unsupported design information"
section. It does not invent values.

### A node cannot be exported

- `UNSUPPORTED_NODE`: the node type has no export path. Try its parent frame.
- `UNSUPPORTED_FORMAT`: PDF is best effort; some nodes cannot produce it. Use PNG or SVG.
- `NODE_NOT_FOUND`: the ID belongs to a different document or page that is not loaded.
- Image bytes may be unavailable for remote library images. The asset list reports skipped
  assets with reasons.

### `figma.fileKey` is not reported

Ordinary development plugins do not receive it. FigBridge derives a local document ID from
the document name and page IDs. Renaming the document or changing its pages produces a new
ID and a new cache namespace. That is expected.

## Large exports

### A batch is slow or hits `JOB_TIMEOUT`

Exports run sequentially with one job in flight per document session. For large files:

1. Run `--dry-run` to see the plan and item count.
2. Export one page or one section at a time.
3. Use `--formats json,png` during iteration; add SVG only for assets you need.
4. Resume with `--resume` after a failure instead of starting over.
5. Raise `--timeout` for slow nodes, within the server's 120-second job cap.

### Memory use grows during a batch

The CLI streams artifacts to disk and does not hold the whole batch in memory. If memory
still grows, check for a very large SVG or PDF artifact and export that node separately. One
artifact is capped at 64 MiB.

### A batch partially completes

Read `manifest.json`: `counts`, `items[].status`, `failures[]` and `warnings[]` explain what
happened. Re-run with `--resume`; completed items are skipped by fingerprint. Use `--force`
to re-export everything.

### Cancellation leaves an item running

Cancellation marks queued items `cancelled` and signals the running job. Figma work already
in flight finishes or hits its deadline. The CLI exits `7`, which is not a failure.

## Versions

### `PROTOCOL_MISMATCH`

The plugin and server were built from different revisions. Rebuild both from the same
checkout and re-import the manifest:

```bash
npm run build
```

The server reports its supported protocol version in the error details. It never silently
accepts an incompatible major version.

### After upgrading

```bash
npm ci
npm run build
figbridge stop
figbridge start
figbridge doctor
```

Re-import the plugin manifest if the manifest or build layout changed.

## Reporting a problem

Include:

- Output of `figbridge doctor --verbose`, with paths redacted.
- The command, exit code and error code.
- Node version, OS, Figma Desktop version.
- Whether the issue reproduces with the plugin open and a single session.

Security issues go to **awbuilds.support@gmail.com**, not a public issue. See
[SECURITY.md](../SECURITY.md).
