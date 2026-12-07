# BabySpend example

This example is an **export profile**, not bundled design data.

1. Open the BabySpend file in Figma Desktop (read-only usage).
2. Run the plugin, pair it, and confirm the session:

   ```bash
   figbridge start
   figbridge connect
   figbridge status
   figbridge screens --all --json | head
   ```

3. Inventory the file and compare with the profile's expected counts:

   ```bash
   figbridge export-all --profile profiles/babyspend.json \
     --output ./designs --dry-run
   ```

4. Export only after reviewing the dry run:

   ```bash
   figbridge export-all --profile profiles/babyspend.json \
     --output ./designs
   ```

Expected tree (per the PRD; actual output follows the real file):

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

The manifest records per-screen fingerprints, file checksums, failures and warnings.
Re-running resumes completed items and re-exports changed designs. Prototype duplicate
copies are excluded by the profile's name patterns; prototype metadata is still available
through `figbridge prototype`.

Do not commit the generated `designs/` directory. Do not modify the Figma document.
