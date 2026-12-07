# Export profiles

Profiles are optional, project-specific configuration for `figbridge export-all`.
They never add BabySpend assumptions to the universal bridge.

```bash
figbridge export-all --profile profiles/babyspend.json --output ./designs --dry-run
figbridge export-all --profile profiles/babyspend.json --output ./designs
```

A profile is validated with the shared `ExportProfileSchema`:

- `categories`: ordered matchers. `page`, `include`, `exclude` and global excludes use
  glob patterns. The first matching category wins.
- `device`, `theme`, `formats`, `pngScale`, `output`: category metadata and layout.
- `expected`: optional counts. They are reported as actual vs expected; they never filter
  designs or fabricate entries.
- `exclude`: global name/node-type exclusions.
- `defaults`: export options applied to every category except where overridden.

Patterns are matched case-insensitively against the screen/section name and page name.
Nothing in a profile can cause writes outside the `--output` root.

## BabySpend

`babyspend.json` reflects the PRD's expected inventory (126 light, 126 dark, 8 tablet,
8 landscape, 6 desktop web, 6 mobile web). The real file may differ. Always run
`--dry-run` first and read the mismatch report. Real BabySpend designs must not be
committed to this repository.
