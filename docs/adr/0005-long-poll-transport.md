# ADR 0005: Use authenticated HTTP long-polling instead of WebSockets

- **Status:** Accepted
- **Date:** 2026-12-07

## Context

The plugin must initiate all traffic because the server cannot call the Plugin API. The PRD
prefers authenticated HTTP long polling for the MVP and allows WebSockets later. The plugin
runs in a sandbox with modest networking support and must survive sleep, reloads and Figma
restarts.

## Decision

- The plugin calls `GET /v1/plugin/jobs?waitMs=25000` with its session token.
- `200` returns one job; `204` means the wait expired.
- `waitMs` is clamped to `[1000, 30000]`.
- One job may be in flight per session. Additional jobs stay queued.
- The plugin applies bounded exponential backoff (1s, 2s, 4s, 8s, 15s with jitter) on
  network errors; a successful poll resets it.
- Every successful poll refreshes the session heartbeat. A separate heartbeat exists for
  periods without polls.

## Consequences

- No WebSocket handshake, upgrade, ping/pong or reconnect state machine. Reconnection is
  just another HTTP request.
- Natural backpressure: a session cannot be handed more work while it has one job.
- Idle polling costs one request per 25 seconds per session, which is negligible on loopback.
- New work wakes an open waiter immediately; latency is not tied to the poll interval.
- A proxy or firewall that buffers responses would break long polling. FigBridge is loopback
  only, so this is out of scope.
- WebSockets remain possible later without changing the job model; that would be a transport
  change behind the same queue.
