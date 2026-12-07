import { access, readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const manifestPath = path.join(root, "packages/figma-plugin/manifest.json");
const errors = [];

let manifest;
try {
  manifest = JSON.parse(await readFile(manifestPath, "utf8"));
} catch (error) {
  console.error(`Cannot read manifest: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

for (const field of ["name", "id", "api", "main", "editorType", "documentAccess"]) {
  if (manifest[field] === undefined) errors.push(`missing required field: ${field}`);
}
if (!Array.isArray(manifest.editorType) || !manifest.editorType.includes("figma")) {
  errors.push("editorType must include 'figma'");
}
if (manifest.documentAccess !== "dynamic-page") {
  errors.push("documentAccess must be 'dynamic-page'");
}
const network = manifest.networkAccess;
if (!network || !Array.isArray(network.allowedDomains) || network.allowedDomains.length === 0) {
  errors.push("networkAccess.allowedDomains must be a non-empty array");
}
if (network && Array.isArray(network.allowedDomains) && network.allowedDomains.includes("*")) {
  errors.push("networkAccess.allowedDomains must not include '*'");
}
if (network && !Array.isArray(network.devAllowedDomains)) {
  errors.push("networkAccess.devAllowedDomains must be an array");
}
for (const domain of ["http://localhost:3846"]) {
  if (
    network &&
    Array.isArray(network.devAllowedDomains) &&
    !network.devAllowedDomains.includes(domain)
  ) {
    errors.push(`devAllowedDomains must include ${domain}`);
  }
}

for (const key of ["main", "ui"]) {
  const value = manifest[key];
  if (typeof value !== "string") continue;
  const target = path.join(root, "packages/figma-plugin", value);
  try {
    await access(target);
  } catch {
    errors.push(`${key} file does not exist: ${value} (run npm run build:plugin)`);
  }
}

if (errors.length > 0) {
  console.error("Manifest validation failed:");
  for (const error of errors) console.error(` - ${error}`);
  process.exit(1);
}
console.log("Plugin manifest is valid.");
