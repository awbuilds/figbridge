# BabySpend profile

BabySpend is the first real-world target for FigBridge: an Android-first Kotlin
Multiplatform application whose Figma file is organized into light mode, dark mode, and
public website plus adaptive layouts.

This repository contains **only a generic export profile**. It does not contain BabySpend
designs, exported assets, source code or credentials. The Figma document and the BabySpend
application repository are off-limits to contributors; do not modify either.

- Figma file: <https://www.figma.com/design/bHwSrpOS1sM7y0TmWSA33h>
- Package name: `com.awbuilds.babyspend`
- Profile: [`profiles/babyspend.json`](../profiles/babyspend.json)

## Expected inventory (verified by live dry run)

These counts come from the original PRD and were **confirmed by the live dry run on
2026-12-07**: every category matched. The profiler prints actual versus expected counts and
never adjusts the document to match the expectation.

| Category                 | Page  | Expected |
| ------------------------ | ----- | -------- |
| Light mode phone screens | `01*` | 126      |
| Dark mode phone screens  | `02*` | 126      |
| Tablet portrait          | `03*` | 8        |
| Landscape                | `03*` | 8        |
| Website desktop          | `03*` | 6        |
| Website mobile           | `03*` | 6        |
| **Total**                |       | **280**  |

The PRD also expects 126 duplicate prototype screen copies and prototype scenario menus to be
excluded from normal design exports. The live inventory contains them; the profile excludes
names containing `prototype`, and the 280-screen plan excludes them successfully.

If the live inventory differs, the dry run reports the difference. Treat the report as the
truth and the PRD table as a claim to check.

## Before you start

1. Read [INSTALLATION.md](INSTALLATION.md) and pair the plugin.
2. Open the BabySpend file in Figma Desktop. Viewing it is enough; do not edit it.
3. Confirm the plugin reports the document:

   ```bash
   figbridge document
   figbridge pages
   ```

4. Check that page names match the profile's page patterns (`01*`, `02*`, `03*`). If the
   pages are named differently in the live file, edit a copy of the profile rather than
   changing the Figma document.

## Dry run first

Always inspect the plan before writing files:

```bash
figbridge export-all \
  --profile profiles/babyspend.json \
  --output ./designs \
  --dry-run
```

The dry run prints:

- Each category and the page it matched.
- Screens that would be exported, with node IDs and target directories.
- Screens excluded by the profile's name patterns, and which pattern matched.
- Actual versus expected counts per category.
- Warnings for pages that matched no category or screens that matched several.

Nothing is written during a dry run, including the manifest.

## Export

```bash
figbridge export-all \
  --profile profiles/babyspend.json \
  --output ./designs
```

Expected layout, per the PRD:

```text
designs/
├── manifest.json
├── DESIGN_INDEX.md
├── light/
├── dark/
├── tablet/
├── landscape/
├── website/
│   ├── desktop/
│   └── mobile/
├── tokens/
├── components/
└── assets/
```

Per-screen directories use the index, a slug and the node ID, for example
`light/03-home--3-106/`, and contain `design.json`, `supplement.json`, `preview.png`,
`spec.md`, `metadata.json`, plus `screen.svg` or `screen.jpg` when requested, and `assets/`
when the screen has asset-worthy content.

The manifest records per-item fingerprints, file checksums, failures and warnings. Re-running
with `--resume` skips completed items whose design fingerprint has not changed.

## How exclusions work

Exclusions are pattern-based, case-insensitive, and match the screen or section name and the
page name. They are not hardcoded BabySpend rules; they live entirely in the profile.

| Pattern           | Applied to               |
| ----------------- | ------------------------ |
| `*prototype*`     | Global and each category |
| `*copy*`          | Global and each category |
| `*scenario*`      | Global and each category |
| `*flow*`          | Global                   |
| Node type `SLICE` | Global                   |

Category matchers are ordered and the first match wins. Tablet, landscape and website
categories share page `03*` and separate themselves with `*tablet*`, `*landscape*`,
`*desktop*` and `*mobile*` names.

Consequences to expect:

- A real screen whose name contains "copy", "prototype", "scenario" or "flow" is skipped.
  The dry run lists it so you can decide.
- Screens renamed after export change the target directory name. The node ID suffix keeps
  directories unique, but a rename produces a new directory.
- Adding a category to the profile does not change the universal bridge. Keep BabySpend
  assumptions here.

## Prototype data is separate

Prototype flows and reactions are not part of the screen export. Export them explicitly:

```bash
figbridge prototype --page "01 Light"
figbridge prototype --json > prototypes.json
```

Prototype duplicate frames are excluded from normal exports by name pattern, but their
navigation data remains available through this command. Do not treat a prototype frame as a
separate product screen.

## Reading a mismatch report

After a dry run or export, compare:

```bash
jq '.counts, [.items[] | select(.status != "complete") | {name, status, error}]' designs/manifest.json
```

Common causes of a mismatch:

| Symptom                                | Likely cause                                                                                                      |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Fewer light/dark screens than expected | Screens are components, instances or inside sections the profile did not match; or names contain an excluded word |
| More screens than expected             | Prototype copies are named differently from the exclusion patterns                                                |
| Tablet or landscape counts swapped     | `*tablet*`/`*landscape*` both match a name; the first matching category wins                                      |
| Website pages missing                  | Page names do not match `03*`, or the screens are not frames/sections                                             |
| Everything on one page                 | Profile page patterns do not match the live page names                                                            |
| Duplicate names                        | Expected. Directories include the node ID                                                                         |

Do not change the Figma document to satisfy the profile. Adjust a local copy of the profile,
or report the discrepancy.

## Cost and time

The PRD expects 280 designs. A full export is a long sequential run: one job in flight per
document, design JSON plus PNG at 2× plus SVG and assets for each screen. Keep Figma open and
the machine awake. If the run is interrupted, resume rather than restart:

```bash
figbridge export-all --profile profiles/babyspend.json --output ./designs --resume
```

Use `--formats json,png` during iteration to skip SVG work you do not need yet.

## Repository hygiene

- Do not commit `designs/`. It is gitignored for a reason.
- Do not commit real BabySpend exports, screenshots or assets anywhere in this repository.
- Synthetic fixtures under `examples/` must not contain BabySpend content.
- Do not modify the BabySpend Figma document, its pages, styles or prototype.
- Do not modify the BabySpend application repository as part of bridge work.

## Status

The profile is validated by the shared schema and was exercised against the live file. The dry
run planned exactly 280 screens (126/126/8/8/6/6); the resumed batch completed **280/280 with
0 failures**, 50 MB of output, and tokens/components/prototype extras. The generated
`designs/` directory is not committed.
