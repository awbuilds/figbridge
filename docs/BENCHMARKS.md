# Benchmarks

These are **protocol-level synthetic benchmarks**, not Figma measurements. A local fake
plugin answers `node.design`, `node.export` (PNG/SVG) and asset jobs with tiny generated
bytes. They exercise the bridge server, job queue, artifact streaming, cache indexing,
fingerprinting and export-session orchestration without a real Figma document.

Run them yourself after `npm run build`:

```bash
node scripts/benchmark-batch.mjs --items 300
```

## 2026-12-07 · Apple M3 Pro · Node 26.12.0 · macOS 27.2.1

| Items | Jobs/item | Cold export           | Warm (reuse)          | Reused  | RSS    |
| ----- | --------- | --------------------- | --------------------- | ------- | ------ |
| 100   | 3         | 1.62 s · 61.6 items/s | 1.83 s · 54.6 items/s | 100/100 | 174 MB |
| 300   | 3         | 5.06 s · 59.3 items/s | 5.28 s · 56.8 items/s | 300/300 | 208 MB |

Warm runs still export the design JSON to compute the fingerprint, then reuse cached PNG/SVG
artifacts; that is why they are not dramatically faster. RSS stays bounded because items are
processed sequentially and artifacts are streamed/committed one at a time.

## What this does not measure

- Real Figma `exportAsync` time, image memory, or the effect of large frames.
- Real network/UDP/browser long-poll behaviour in the Figma sandbox.
- A 280-screen BabySpend file, image-heavy assets, or PNG sizes of several megabytes.
- Disk throughput on a full or encrypted volume.

A live large-file benchmark belongs in the manual integration record, not here. Do not quote
these numbers as Figma performance.
