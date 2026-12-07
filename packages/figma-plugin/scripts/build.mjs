/* global process, console, setTimeout, clearTimeout */
/**
 * FigBridge plugin build.
 *
 * - src/main.ts  -> dist/main.js   (IIFE, browser target, no Node builtins)
 * - src/ui.ts    -> inlined into dist/ui.html together with src/ui.css
 *
 * Usage: node scripts/build.mjs [--watch] [--minify]
 */

import { build, context } from "esbuild";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { existsSync, watch } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(packageRoot, "src");
const outDir = path.join(packageRoot, "dist");
const args = new Set(process.argv.slice(2));
const watchMode = args.has("--watch");
const minify = args.has("--minify") || process.env.FIGBRIDGE_PLUGIN_MINIFY === "1";

const sharedOptions = {
  bundle: true,
  platform: "browser",
  format: "iife",
  target: ["es2020"],
  minify,
  sourcemap: false,
  legalComments: "none",
  logLevel: "silent",
  absWorkingDir: packageRoot,
  define: { "process.env.NODE_ENV": '"production"' },
};

function fail(message) {
  console.error(`[figbridge-plugin] ${message}`);
  process.exitCode = 1;
}

async function buildMain() {
  await build({
    ...sharedOptions,
    entryPoints: [path.join(srcDir, "main.ts")],
    outfile: path.join(outDir, "main.js"),
  });
}

async function buildUiBundle() {
  const result = await build({
    ...sharedOptions,
    entryPoints: [path.join(srcDir, "ui.ts")],
    write: false,
  });
  const output = result.outputFiles?.[0];
  if (!output) throw new Error("esbuild produced no UI bundle.");
  return output.text;
}

async function buildUiPage() {
  const [js, css, template] = await Promise.all([
    buildUiBundle(),
    readFile(path.join(srcDir, "ui.css"), "utf8"),
    readFile(path.join(srcDir, "ui.html"), "utf8"),
  ]);

  if (!template.includes("__FIGBRIDGE_CSS__") || !template.includes("__FIGBRIDGE_UI_JS__")) {
    throw new Error(
      "src/ui.html is missing the __FIGBRIDGE_CSS__ or __FIGBRIDGE_UI_JS__ placeholder.",
    );
  }

  // Never let a bundled string terminate the inline <script> element.
  const safeJs = js.replace(/<\/script/gi, "<\\/script");
  const safeCss = css.replace(/<\/style/gi, "<\\/style");

  const html = template
    .replace("__FIGBRIDGE_CSS__", () => safeCss)
    .replace("__FIGBRIDGE_UI_JS__", () => safeJs);

  await writeFile(path.join(outDir, "ui.html"), html);
}

async function validateManifest() {
  const manifestPath = path.join(packageRoot, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const expected = new Set(["dist/main.js", "dist/ui.html"]);
  for (const field of ["main", "ui"]) {
    if (!expected.has(manifest[field])) {
      throw new Error(`manifest.json ${field} must point at a dist entry point.`);
    }
    if (!existsSync(path.join(packageRoot, manifest[field]))) {
      throw new Error(`manifest.json references missing file ${manifest[field]}.`);
    }
  }
  if (manifest.documentAccess !== "dynamic-page") {
    throw new Error("manifest.json must use documentAccess: dynamic-page.");
  }
}

async function report() {
  const files = ["main.js", "ui.html"];
  const sizes = [];
  for (const file of files) {
    try {
      const info = await stat(path.join(outDir, file));
      sizes.push(`${file} ${(info.size / 1024).toFixed(1)} KiB`);
    } catch {
      fail(`expected build output dist/${file} is missing`);
    }
  }
  console.log(`[figbridge-plugin] built ${sizes.join(", ")}${minify ? " (minified)" : ""}`);
}

async function buildAll() {
  await mkdir(outDir, { recursive: true });
  await Promise.all([buildMain(), buildUiPage()]);
  await validateManifest();
  await report();
}

async function runWatch() {
  await mkdir(outDir, { recursive: true });

  let uiTimer;
  const rebuildUi = () => {
    if (uiTimer !== undefined) clearTimeout(uiTimer);
    uiTimer = setTimeout(() => {
      buildUiPage()
        .then(report)
        .catch((error) => fail(error instanceof Error ? error.message : String(error)));
    }, 120);
  };

  const watcher = watch(srcDir, { recursive: true }, (_event, filename) => {
    if (filename === null) return;
    const name = String(filename);
    if (name === "main.ts") return; // esbuild watches the main-sandbox graph
    rebuildUi();
  });

  const mainContext = await context({
    ...sharedOptions,
    entryPoints: [path.join(srcDir, "main.ts")],
    outfile: path.join(outDir, "main.js"),
    plugins: [
      {
        name: "figbridge-report",
        setup(buildApi) {
          buildApi.onEnd((result) => {
            if (result.errors.length === 0) {
              console.log("[figbridge-plugin] rebuilt main.js");
            }
          });
        },
      },
    ],
  });

  await mainContext.watch();
  await buildAll();

  console.log("[figbridge-plugin] watching src/ (Ctrl+C to stop)");

  const shutdown = async () => {
    watcher.close();
    await mainContext.dispose();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

try {
  if (watchMode) await runWatch();
  else await buildAll();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
