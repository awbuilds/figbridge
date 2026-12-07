## Summary

<!-- What changed and why? Keep it concrete. -->

## Scope

- [ ] Bridge server
- [ ] Figma plugin
- [ ] CLI
- [ ] Shared protocol/contract
- [ ] Website/docs
- [ ] CI/release

## Testing

<!-- Paste the commands you ran and their results. Do not claim live Figma verification from mocks. -->

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

## Screenshots / recordings

<!-- For UI changes only. Do not include real client design data. -->

## Checklist

- [ ] Read-only Figma access preserved (no document writes, no REST API, no MCP).
- [ ] No secrets, tokens or real design exports committed.
- [ ] Zod validation and structured errors used at new boundaries.
- [ ] Tests cover success and failure paths.
- [ ] Public commands/endpoints documented.
- [ ] `docs/HANDOFF.md` and a timestamped handoff updated.
- [ ] This PR does not merge into `main` without explicit review.
