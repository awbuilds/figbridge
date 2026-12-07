# Installation

This guide installs FigBridge v0.0.1 from source on macOS, then pairs the Figma development
plugin and runs a first export. Windows notes follow.

v0.0.1 is distributed as a GitHub Release and a source checkout. It is **not** on the npm
registry and the plugin is **not** in Figma Community. Do not run `npm i -g figbridge`; it
will fail until a registry release exists.

This guide describes the v0.0.1 install flow. The project is under active development: check
[ACCEPTANCE.md](ACCEPTANCE.md) for which commands are present in the build you have, and
[INTEGRATION_TESTS.md](INTEGRATION_TESTS.md) for the recorded live run and remaining manual items.

## Requirements

| Requirement   | Version / notes                                                       |
| ------------- | --------------------------------------------------------------------- |
| Node.js       | 22.23.4 or newer. 24 and 26 are supported.                            |
| npm           | The npm bundled with your Node release.                               |
| Figma Desktop | macOS 14+ or Windows 11. There is no Figma Desktop for Linux.         |
| Figma account | Any account that can open the file. A paid plan is not required.      |
| Disk          | The repository plus export output. The cache lives in `~/.figbridge`. |

No Figma personal access token is needed. FigBridge never asks for one.

Check your Node version:

```bash
node --version    # v22.23.4 or newer
npm --version
```

## macOS

### 1. Clone and build

```bash
git clone https://github.com/awbuilds/figbridge.git
cd figbridge
npm ci
npm run build
```

`npm run build` builds `packages/shared`, `packages/bridge-server`, `packages/cli` and
`packages/figma-plugin`. The plugin build writes `packages/figma-plugin/dist/main.js` and
`packages/figma-plugin/dist/ui.html`; Figma loads those files.

Verify the plugin manifest points at real files:

```bash
npm run validate:manifest
```

### 2. Make `figbridge` available

Option A — link the workspace package:

```bash
npm link --workspace @figbridge/cli
figbridge --version
```

Option B — run it without installing:

```bash
node packages/cli/dist/index.js --version
npm run figbridge -- --version
```

Option C — a shell alias for the checkout:

```bash
alias figbridge="node $PWD/packages/cli/dist/index.js"
```

`npm link --workspace @figbridge/cli` keeps the CLI pointed at this checkout and resolves
`@figbridge/shared` and `@figbridge/bridge-server` from the repository. Re-run
`npm run build` after pulling changes; the link follows the build output.

`npm install -g ./packages/cli` is deliberately not listed: the CLI depends on
`@figbridge/shared` and `@figbridge/bridge-server` at version `0.0.1`, which are workspace
packages and not on the npm registry. A global install from the folder would fail to resolve
them.

### 3. Start the server

```bash
figbridge start
figbridge status
```

`start` runs the server in the background and writes a PID file under `~/.figbridge/run/`.
Use `figbridge start --foreground` to keep it in the terminal, and
`figbridge start --log-level debug --pretty` while diagnosing.

The default address is `http://127.0.0.1:3846` for the CLI/API. The plugin uses
`http://localhost:3846` because Figma's manifest validator rejects IPv4 literals in
`devAllowedDomains`; the bridge listens on both `127.0.0.1` and `::1`.

### 4. Import the development plugin

1. Open Figma Desktop.
2. Open the document you want to read.
3. Choose **Plugins → Development → Import plugin from manifest…**
4. Select `packages/figma-plugin/manifest.json` from the checkout.
5. Confirm. **FigBridge — Local** now appears under **Plugins → Development**.

The manifest sets `documentAccess: "dynamic-page"` and allows only
`http://localhost:3846`. It does not request any other network
access.

### 5. Pair the plugin

```bash
figbridge connect --label "MacBook Pro"
```

This prints an 8-character, single-use code. In Figma, run **FigBridge — Local**, paste the
code into the pairing field and confirm. The code expires after 10 minutes and allows at
most five attempts. Creating a new code invalidates the previous unused code.

The plugin stores a device token in `figma.clientStorage`; the session token stays in plugin
memory. The server stores only SHA-256 hashes.

Confirm the session:

```bash
figbridge status
figbridge sessions
figbridge document
```

### 6. First export

Select a frame in Figma, then read its node ID:

```bash
figbridge selection
figbridge screens --limit 5
```

Export one screen:

```bash
figbridge export-screen "3:106" --output ./designs/03-home
ls -R ./designs/03-home
```

You should see `design.json`, `supplement.json`, `metadata.json`, `preview.png`, `spec.md`
and, when the screen contains image or icon assets, an `assets/` directory with an
`index.json` inventory.

Verify the files:

```bash
file ./designs/03-home/preview.png        # PNG image data
node -e "JSON.parse(require('fs').readFileSync('./designs/03-home/design.json'))"
head -40 ./designs/03-home/spec.md
```

Compare `preview.png` with the frame in Figma by eye. Export scale defaults to `2`; pass
`--scale 1` for a 1× image.

### 7. Run the doctor

```bash
figbridge doctor
figbridge doctor --verbose
```

`doctor` reports Node version, server reachability, port availability, token file
permissions, plugin manifest references, session state and cache health. Include its output
in bug reports after redacting local paths.

## Windows

Figma Desktop for Windows behaves the same, with these differences:

- Use PowerShell or Windows Terminal. The commands are otherwise identical.
- Paths use `%USERPROFILE%\.figbridge` instead of `~/.figbridge`.
- File permissions use Windows ACLs. The CLI token is protected by the user profile ACL
  rather than POSIX mode `0600`; `doctor` reports what it can verify.
- If `npm link` requires elevation, prefer `node packages\cli\dist\index.js` or a PowerShell
  function:

  ```powershell
  function figbridge { node "$PWD\packages\cli\dist\index.js" @args }
  ```

- Long paths: keep the checkout and export root short, for example `C:\src\figbridge` and
  `C:\designs`. Deep export trees can exceed the legacy 260-character limit.
- Windows Defender may scan large PNG exports on write. The first batch can be slower.

## Changing the port

```bash
figbridge start --port 4000
figbridge --server http://127.0.0.1:4000 status
```

The plugin manifest is pinned to port `3846`. If you change the server port, edit
`packages/figma-plugin/manifest.json` `networkAccess.devAllowedDomains`, rebuild the plugin,
and re-import the manifest in Figma. Figma caches development plugin manifests, so re-import
rather than only restarting the plugin.

Keep the canonical address `127.0.0.1` in documentation and scripts. `localhost` is allowed
by the manifest and the server's `Host` allowlist, but on some systems it resolves to `::1`
first.

## Environment variables

| Variable               | Used by     | Effect                                                                               |
| ---------------------- | ----------- | ------------------------------------------------------------------------------------ |
| `FIGBRIDGE_HOME`       | server, CLI | Overrides the state and cache root, default `~/.figbridge`. Useful for tests and CI. |
| `FIGBRIDGE_HOST`       | server      | Default bind host. Still restricted to loopback.                                     |
| `FIGBRIDGE_PORT`       | server, CLI | Default port, `3846`. `start --port` wins.                                           |
| `FIGBRIDGE_LOG_LEVEL`  | server      | `trace`, `debug`, `info`, `warn` or `error`.                                         |
| `FIGBRIDGE_LOG_PRETTY` | server      | `1` enables pretty stdout logs. `FIGBRIDGE_PRETTY` is also read.                     |
| `FIGBRIDGE_SERVER_URL` | CLI         | Default server URL. `--server` wins.                                                 |
| `FIGBRIDGE_TOKEN`      | CLI         | CLI token override for scripts. Prefer the `0600` token file.                        |

Precedence is explicit flag, then environment, then default. `FIGBRIDGE_TOKEN` is convenient
for CI and tests; it is not more secure than the token file, so do not put it in a shared
shell profile or a committed `.env`.

## Uninstall

```bash
figbridge disconnect --yes     # revoke devices and sessions
figbridge stop                 # stop the server
npm unlink -g @figbridge/cli   # remove the global link, if you created one
rm -rf ~/.figbridge            # state, cache and logs
```

Then remove the plugin in Figma through the Development section of the Plugins menu. The
exact menu label varies by Figma version. Delete the checkout when you no longer need it.

Removing `~/.figbridge` deletes cached exports and pairing state. Files you exported into a
project directory are not touched; delete those yourself.

## Next steps

- [API](API.md) — call the server directly.
- [OpenCode](OPENCODE.md) — wire an agent to exported files.
- [Troubleshooting](TROUBLESHOOTING.md) — if pairing or export fails.
- [Compatibility](COMPATIBILITY.md) — platforms, plans and Plugin API limits.
