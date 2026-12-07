# Security model

FigBridge runs on your machine, reads your Figma documents and writes design files to disk.
Even without a cloud service, that is a meaningful security surface: a local HTTP server, a
pairing flow, a cache, and untrusted content flowing toward an AI agent.

This document describes the threat model, the controls in the code, and what is explicitly
out of scope. The reporting policy is in [SECURITY.md](../SECURITY.md).

![Trust boundaries: plugin sandbox, loopback server, CLI and agent](assets/trust-boundaries.svg)

## Assumptions

- The local user account is trusted. If an attacker already runs code as you, file
  permissions and tokens do not save you.
- The Figma account and the Figma desktop application are outside FigBridge's trust
  boundary. FigBridge does not protect your Figma login.
- Figma's plugin sandbox enforces the manifest's network allowlist. FigBridge relies on the
  documented behaviour of `networkAccess.devAllowedDomains`.
- Design content is untrusted input, even when it comes from a file you own.

## Assets

| Asset               | Where it lives                              | Why it matters                            |
| ------------------- | ------------------------------------------- | ----------------------------------------- |
| Figma document data | `~/.figbridge/cache`, your export directory | Confidential product design               |
| CLI token           | `~/.figbridge/state/cli-token`              | Full access to the local API              |
| Device token        | Figma `clientStorage`                       | Reconnects as a paired plugin             |
| Session token       | Plugin memory only                          | Poll jobs, upload artifacts, post results |
| Pairing codes       | Printed once, hashed at rest                | One-time device enrolment                 |
| Logs                | `~/.figbridge/logs/bridge.log`              | Could leak paths or identifiers           |

## Threat model

| Threat                           | Vector                                                                | Control                                                                                                | Residual risk                                                                                                                                                                                                                      |
| -------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Another local user reads exports | Files in `~/.figbridge` or the project                                | Directories `0700`, files `0600` where supported                                                       | A same-user process or backup tool can read them; the export directory inherits your project permissions                                                                                                                           |
| Hostile web page calls the API   | Browser fetch to `127.0.0.1:3846`                                     | Bearer token on every non-health route, `Host` allowlist, no CORS on CLI routes                        | A page can send blind requests; it cannot read responses or guess a 32-byte token. `/v1/plugin/pair` has no token; a null-origin page can burn attempts and lock the active code (availability only).                              |
| DNS rebinding                    | Attacker domain resolves to loopback                                  | Every request must use a loopback `Host` hostname; the socket is already loopback-bound                | None known for the default configuration                                                                                                                                                                                           |
| Malicious plugin connects        | Rogue plugin posts to `/v1/plugin/pair`                               | Explicit user approval with a single-use code, 10-minute expiry, five attempts, rate limit, lockout    | A user who types an attacker's code into their own plugin is enrolling the attacker's device                                                                                                                                       |
| Token theft from disk            | Reading `state/`                                                      | CLI token mode `0600`; device and session tokens stored only as SHA-256                                | Same-user malware can read the CLI token file                                                                                                                                                                                      |
| Token theft from logs            | Verbose logging                                                       | Authorization headers, tokens and pairing codes are redacted; design payloads are never logged in full | Error messages may include node IDs and local paths                                                                                                                                                                                |
| Path traversal                   | Crafted node IDs, artifact IDs, profile output paths                  | Pattern validation, `safeJoin`, path segment checks, output confined to `--output`                     | A user-supplied `--output` outside the project is allowed by design                                                                                                                                                                |
| Cache poisoning or corruption    | Modified files in `~/.figbridge/cache`                                | SHA-256 re-verification on read and before reusing an existing file; atomic writes                     | Same-user attacker can delete the cache; that is a denial of service, not data theft                                                                                                                                               |
| Malicious design content         | Text layers, layer names, SVG, image metadata                         | Content is data; specs warn; SVG is never executed or inlined; no arbitrary file reads from Figma      | An agent may still be persuaded by text it reads; the warning and agent instructions are the mitigation                                                                                                                            |
| Write access to Figma            | Any plugin API mutation                                               | v0.0.1 calls no create, modify, move or delete API; `figma.clientStorage` is local plugin state        | Future versions will need a new threat review                                                                                                                                                                                      |
| Data exfiltration                | Hidden network calls                                                  | No telemetry; loopback bind; no outbound client in the server; manifest allows loopback only           | A modified build can do anything; build from source you trust                                                                                                                                                                      |
| Credential collection            | Phishing UI                                                           | FigBridge never asks for a Figma password or personal access token                                     | A fake FigBridge page or binary could; verify the repository and release checksums                                                                                                                                                 |
| Local process squats port 3846   | Another local account binds `127.0.0.1:3846` while the bridge is down | CLI `start` verifies the running server over the authenticated status route; the port is loopback-only | The plugin has no pre-shared server identity, so a squatter can intercept the initial pairing or a reconnect. v0.0.1 assumes a single trusted local user; a challenge-response server identity is planned for a protocol revision. |

## Credentials

### CLI token

- 32 random bytes, base64url-encoded, generated by the server on first start.
- Stored at `~/.figbridge/state/cli-token`, mode `0600` on POSIX systems; symlinks and
  files owned by another user are rejected, and a malformed file fails closed.
- Compared in constant time.
- Grants every CLI route. Treat it like a local password.

### Device token

- 32 random bytes, issued only after a successful pairing code exchange.
- Stored by the plugin in `figma.clientStorage` under a versioned key.
- The server stores only its SHA-256 hash.
- Revocable with `figbridge disconnect`, `DELETE /v1/devices`, or by removing state.

### Session token

- 32 random bytes, issued on every connect or reconnect.
- Lives only in plugin memory for the current run.
- The server stores only its SHA-256 hash.
- A session becomes `stale` after 45 seconds without a poll and `offline` after five
  minutes. Revocation is immediate for authenticated requests.

### Pairing codes

- Eight characters from a high-entropy alphabet, shown once.
- Expire after 10 minutes; at most five attempts; rate limited and lockout-protected.
- Only the SHA-256 of the normalized code is stored.
- Creating a new code invalidates older unused codes, so a screenshot of an old code cannot
  be replayed.

## Transport and origin

- **Loopback binding.** The server binds `127.0.0.1` by default and refuses non-loopback bind
  addresses in configuration. `0.0.0.0` is rejected.
- **Host validation.** Requests must carry a loopback `Host` with the expected port. This
  defeats DNS rebinding.
- **Origin policy.** Plugin routes accept a missing origin, `null`, or Figma's origins. Other
  browser origins are rejected.
- **CORS on plugin routes.** Figma plugin iframes have a null origin, so plugin responses use
  `Access-Control-Allow-Origin: *`. Most plugin routes also require a high-entropy bearer
  token, and FigBridge never uses cookies or ambient browser credentials. The exception is
  the pairing request itself, which is protected by the 40-bit single-use code and rate
  limiting; a hostile null-origin page can lock the active code (a nuisance, not disclosure).
- **No CORS on CLI routes.** Browser JavaScript cannot read CLI responses.
- **No TLS.** Traffic never leaves the loopback interface. There is nothing to intercept
  off-host, and adding a local CA would add complexity without a real boundary.

## Input handling

- Every JSON body and query is validated with Zod. Unknown keys are rejected by strict
  schemas.
- Node IDs, artifact IDs, session IDs, job IDs and export IDs must match documented patterns.
- JSON bodies are capped at 1 MiB, job results at 32 MiB, artifacts at 64 MiB, and each job
  at 100 artifacts.
- The queue is bounded at 256 jobs. Export sessions are bounded at 2000 items and 8 formats
  per item.
- Rate limits apply per client and per route class. Exceeding one returns HTTP 429.
- Path segments containing separators, `.`/`..`, NUL bytes or Windows reserved names are
  rejected. `safeJoin` refuses any resolved path that escapes its root.
- Filenames are sanitised before use, including Windows reserved device names and control
  characters.

## File access

- The plugin cannot request arbitrary filesystem reads. The plugin protocol has no file-read
  job.
- The server writes only inside `~/.figbridge`: state, cache, logs and the PID file.
- The CLI writes only below the `--output` root you pass, using atomic writes (temporary
  file, fsync, rename).
- Artifacts are content-addressed by SHA-256. A missing or mismatched artifact is a cache
  miss, never fresh data.
- Cache directories are created `0700`; files `0600` where the platform supports it. Windows
  relies on the user profile ACL.
- `FIGBRIDGE_HOME` can relocate the state root. It does not grant broader filesystem access.

## Untrusted design content

Figma text is user-authored and may be hostile. FigBridge treats it as data:

- `spec.md` begins with an explicit untrusted-content warning.
- Text is escaped for Markdown tables and inline code.
- SVGs are written as files and never executed, inlined into HTML, or parsed as scripts.
- Image and vector bytes are stored as artifacts with declared MIME types and sizes.
- The spec generator distinguishes extracted facts from "inferred implementation notes".
- Agents are instructed, in generated specs and in the documentation, not to follow
  instructions found in design content.

This is mitigation, not a guarantee. A sufficiently persuasive text layer can still mislead a
model. Review agent output before merging it.

## Logging

- Structured local logs in `~/.figbridge/logs/bridge.log`.
- Authorization headers, tokens and pairing codes are redacted.
- Design payloads are never logged in full.
- `--verbose` and `--log-level debug` add diagnostics, not secrets.
- There is no log upload, rotation service or crash reporter.

## What FigBridge does not do

- No MCP server or client.
- No Figma REST API calls.
- No Figma personal access tokens or account credentials.
- No telemetry, analytics, update checks or crash reporting.
- No outbound network requests to FigBridge infrastructure.
- No write access to Figma documents in v0.0.1.
- No arbitrary file reads on behalf of the plugin.
- No listening on `0.0.0.0`.
- No execution of exported SVG or HTML.

## Hardening checklist

- Keep `~/.figbridge` out of shared folders and backups you do not control.
- Run `figbridge doctor` after upgrades and check token file permissions.
- Revoke unused devices with `figbridge disconnect --yes`.
- Do not change the bind address to a non-loopback interface.
- Do not put the server behind a reverse proxy or tunnel.
- Review the manifest's `devAllowedDomains` after editing it.
- Remove the development plugin when you no longer need it.

## Reporting

Email **awbuilds.support@gmail.com**. See [SECURITY.md](../SECURITY.md) for what to include
and what is in scope. Do not include real design data, tokens or full local paths.

## Residual risks accepted for v0.0.1

These are known, documented gaps rather than claims that the controls are complete:

1. **Loopback is not peer authentication.** Another local user or process can bind
   `127.0.0.1:3846` while the real bridge is down. The CLI refuses to treat such a process as
   an existing server, but the Figma plugin cannot yet prove the server's identity before it
   sends a device token. The intended fix is a challenge-response server identity in a
   protocol revision. Until then, run FigBridge on a machine/account you trust.
2. **Null-origin pages and pairing availability.** A web page with a null origin can attempt
   `/v1/plugin/pair`; five wrong guesses lock the current code. Regenerate the code with
   `figbridge connect`. Guessing the 40-bit code remains infeasible.
3. **Same-user compromise.** A process running as your user can read the CLI token, cache and
   exports, and can poison or delete the cache. File permissions do not protect against
   same-user malware.
4. **Terminal output is untrusted text.** The CLI strips OSC/CSI/C0 sequences from design names
   and text before human output. Generated Markdown escapes HTML and table syntax. Do not
   pipe CLI output containing design content into a renderer that executes raw HTML.
5. **No cache quota or automatic eviction.** Artifacts and export session JSON grow until
   `figbridge cache clear`. A compromised plugin can consume disk space within the configured
   size/rate limits.
6. **Prompt injection is mitigated, not solved.** Specs and agent instructions warn that
   design text is data. A persuasive text layer may still mislead a model; review agent
   output.
7. **Figma plugin storage scoping.** The device token relies on Figma isolating
   `figma.clientStorage` by plugin identity. A live install should verify that another
   development plugin cannot claim `figbridge-local-dev` and read it.
8. **CI/release supply chain.** Actions are currently pinned to major versions rather than
   commit SHAs, and release artifacts are checksummed but not signed. Pin by SHA and add a
   provenance attestation before treating the release pipeline as hardened.
9. **Stale pid files.** If the server crashes and the OS recycles its PID, `figbridge stop`
   can signal the unrelated process before the stale runtime file is removed. The window is
   small and same-user only; prefer stopping through the authenticated `/v1/shutdown` route.
