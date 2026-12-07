# Security Policy

FigBridge reads local Figma documents through the official Plugin API and serves them over
loopback. It holds no Figma credentials and sends no design data anywhere. Security still
matters: the server has a local HTTP surface and stores exported designs on disk.

## Supported versions

| Version                     | Supported                             |
| --------------------------- | ------------------------------------- |
| `0.0.1` (developer preview) | Security fixes on a best-effort basis |

There is no long-term support branch yet. Fixes land on `main` through a pull request.

## Reporting a vulnerability

Email **awbuilds.support@gmail.com** with:

- Affected version or commit.
- Operating system, Node version and Figma Desktop version.
- A description of the issue and its impact.
- Reproduction steps or a proof of concept, if you have one.
- Whether you want public credit.

Do not open a public issue for a vulnerability, and do not include real design data or
tokens in a report. Use synthetic node IDs and redact local paths.

You can expect an acknowledgement within a few days. Please allow time for a fix before
public disclosure. There is no paid bug bounty.

## Scope

In scope:

- Authentication and pairing bypass in the bridge server.
- Session or device token leakage beyond the documented storage locations.
- Requests reaching the server from a non-loopback interface or from a hostile origin.
- Path traversal, arbitrary file read or write, and cache poisoning.
- Command injection or code execution through exported design content.
- Exposure of tokens, design payloads or local paths in logs.

Out of scope:

- Attacks that require an already-compromised local user account with access to
  `~/.figbridge`.
- Figma's own plugin sandbox, desktop app or service. Report those to Figma.
- A user intentionally running `figbridge` as root or exposing the port through a proxy.
- Denial of service from a local process that can already saturate your machine.
- Design content that is misleading, offensive or malicious text. FigBridge treats it as
  data; it is not a content moderation system.

## What FigBridge never does

- No Figma REST API calls, no personal access tokens, no account passwords.
- No outbound network calls to FigBridge infrastructure.
- No telemetry, analytics, crash reporting or update checks.
- No write access to Figma documents in v0.0.1.
- No arbitrary filesystem reads requested by the plugin.
- No listening on `0.0.0.0`.
- No execution of exported SVG or HTML.

Full threat model, token lifecycle, file permissions and residual risks:
[docs/SECURITY.md](docs/SECURITY.md).
