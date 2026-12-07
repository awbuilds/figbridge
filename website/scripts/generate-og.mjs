#!/usr/bin/env node
/**
 * Render website/public/og.png (1200 × 630) from scripts/og-template.html.
 *
 * Requires a local Chrome/Chromium. No network access is used: the template is
 * self-contained and only references system fonts.
 *
 * Usage:
 *   node scripts/generate-og.mjs
 *   CHROME_PATH="/path/to/chrome" node scripts/generate-og.mjs
 */

import { existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.join(HERE, "og-template.html");
const OUTPUT = path.resolve(HERE, "..", "public", "og.png");

const candidates = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

const chrome = candidates.find((candidate) => existsSync(candidate));

if (!chrome) {
  console.error("[og] No Chrome/Chromium found.");
  console.error("[og] Set CHROME_PATH to a local Chrome binary and run this script again.");
  console.error("[og] The site keeps working without regenerating og.png.");
  process.exitCode = 1;
} else if (!existsSync(TEMPLATE)) {
  console.error(`[og] Template not found: ${TEMPLATE}`);
  process.exitCode = 1;
} else {
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    "--force-device-scale-factor=1",
    "--window-size=1200,630",
    `--screenshot=${OUTPUT}`,
    pathToFileURL(TEMPLATE).href,
  ];

  const result = spawnSync(chrome, args, {
    stdio: "inherit",
    timeout: 60_000,
  });

  if (result.error) {
    console.error(`[og] Chrome failed: ${result.error.message}`);
    process.exitCode = 1;
  } else if (result.status !== 0) {
    console.error(`[og] Chrome exited with status ${result.status}.`);
    process.exitCode = 1;
  } else if (!existsSync(OUTPUT) || statSync(OUTPUT).size < 1_000) {
    console.error(`[og] Screenshot was not written as expected: ${OUTPUT}`);
    process.exitCode = 1;
  } else {
    console.log(`[og] Wrote ${path.relative(process.cwd(), OUTPUT)} (1200 × 630).`);
  }
}
