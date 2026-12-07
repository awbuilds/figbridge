# Handoff — release candidate and PR

- Date: 2026-12-07 17:56 local
- Branch: `dev` (head `143f962`)
- PR: #1 `dev` → `main`
- Version: 0.0.1

## Completed

- Full live read-only validation on Figma Desktop 126.12.8 / macOS 27.2.1 against the
  BabySpend document.
- BabySpend profile dry run matched 126/126/8/8/6/6 = 280.
- Full batch completed 280/280, 0 failed, 143 resumed after a 429; 50 MB output, including
  tokens, components and prototype data.
- Fixed live findings: nested-screen discovery, light/dark token merging, profile matching,
  Figma `devAllowedDomains`/`fetch` constraints, batch artifact scoping, and CLI 429 retry
  with a larger read budget.
- Fixed all 8 CodeQL high-severity alerts in `143f962`.
- Repository initialised: bootstrap commit on protected `main`, implementation commits on
  `dev`, repo About/topics/security/Pages/branch protection configured.
- Docs updated with the live record: `INTEGRATION_TESTS.md`, `ACCEPTANCE.md`,
  `COMPATIBILITY.md`, `BABYSPEND.md`, `README.md`, website status.

## Verification

- `npm run lint`, `npm run typecheck` clean.
- `npm test`: 29 files, 194 tests pass.
- `npm run test:e2e`: 5 tests pass.
- `npm run build`: plugin `main.js` 517.4 KiB, `ui.html` 460.7 KiB (minified).
- `npm run validate:manifest`, `npm run site:build` (17 pages) pass.
- CI on PR head `143f962`: gate, CodeQL, dependency review, website build, and
  Linux/macOS/Windows verify all pass.

## Pending

- Owner approval to merge PR #1.
- `v0.0.1` tag, GitHub release, Pages verification.
- Cancellation (`IT-11`), agent implementation run, manual Windows Figma run.
- Manual social-preview upload.

## Next recommended action

Get explicit approval, merge PR #1 (squash), tag `v0.0.1`, and verify the release and Pages.
