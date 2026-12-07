#!/usr/bin/env node
/**
 * Copy the public documentation from the repository into Astro's content
 * collection, normalise frontmatter, rewrite Markdown links for the GitHub
 * Pages base path, and emit a manifest for the docs sidebar.
 *
 * The repository docs are the single source of truth. Files in
 * website/src/content/docs and website/src/generated are build artifacts and
 * are gitignored. Run automatically by `predev` and `prebuild`.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEBSITE_ROOT = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(WEBSITE_ROOT, "..");
const DOCS_SOURCE = path.join(REPO_ROOT, "docs");
const DOCS_TARGET = path.join(WEBSITE_ROOT, "src", "content", "docs");
const CHANGELOG_SOURCE = path.join(REPO_ROOT, "CHANGELOG.md");
const CHANGELOG_TARGET = path.join(WEBSITE_ROOT, "src", "content", "changelog");
const DOC_ASSETS_SOURCE = path.join(DOCS_SOURCE, "assets");
const DOC_ASSETS_TARGET = path.join(WEBSITE_ROOT, "public", "docs", "assets");
const GENERATED_DIR = path.join(WEBSITE_ROOT, "src", "generated");
const MANIFEST_PATH = path.join(GENERATED_DIR, "docs.json");

const GROUPS = [
  { id: "start", label: "Getting started", order: 1 },
  { id: "concepts", label: "Concepts", order: 2 },
  { id: "operate", label: "Operating FigBridge", order: 3 },
  { id: "project", label: "Project", order: 4 },
];

/**
 * The public allowlist. `slug` is stable so links can be rewritten even before
 * a file exists; missing files are reported as planned documentation.
 */
const ALLOWLIST = [
  {
    file: "INSTALLATION.md",
    slug: "installation",
    title: "Installation",
    group: "start",
    order: 1,
  },
  {
    file: "COMPATIBILITY.md",
    slug: "compatibility",
    title: "Compatibility",
    group: "start",
    order: 2,
  },
  { file: "OPENCODE.md", slug: "opencode", title: "Using OpenCode", group: "start", order: 3 },
  { file: "FAQ.md", slug: "faq", title: "FAQ", group: "start", order: 4 },
  {
    file: "ARCHITECTURE.md",
    slug: "architecture",
    title: "Architecture",
    group: "concepts",
    order: 1,
  },
  { file: "PROTOCOL.md", slug: "protocol", title: "Protocol v1", group: "concepts", order: 2 },
  { file: "SECURITY.md", slug: "security", title: "Security model", group: "operate", order: 1 },
  { file: "API.md", slug: "api", title: "Server API", group: "operate", order: 2 },
  {
    file: "TROUBLESHOOTING.md",
    slug: "troubleshooting",
    title: "Troubleshooting",
    group: "operate",
    order: 3,
  },
  {
    file: "BABYSPEND.md",
    slug: "babyspend",
    title: "BabySpend profile",
    group: "operate",
    order: 4,
  },
  { file: "ACCEPTANCE.md", slug: "acceptance", title: "Acceptance", group: "project", order: 1 },
  { file: "RELEASING.md", slug: "releasing", title: "Releasing", group: "project", order: 2 },
];

const siteConfig = JSON.parse(await fs.readFile(path.join(WEBSITE_ROOT, "site.json"), "utf8"));
const BASE = String(siteConfig.base || "").replace(/\/+$/, "");
const REPO_URL = String(siteConfig.repo || "").replace(/\/+$/, "");
const FILE_TO_ENTRY = new Map();
const ALLOWLIST_BY_FILE = new Map(ALLOWLIST.map((entry) => [entry.file.toLowerCase(), entry]));

function plainText(markdown) {
  return markdown
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_~]+/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clampDescription(text, limit = 165) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > 80 ? lastSpace : limit).trimEnd()}…`;
}

function splitFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { data: {}, body: raw };
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!pair) continue;
    let value = pair[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    data[pair[1]] = value;
  }
  return { data, body: raw.slice(match[0].length) };
}

function normaliseDoc(raw, entry) {
  const { data, body } = splitFrontmatter(raw.replace(/\r\n/g, "\n"));
  let content = body.trimStart();

  let h1 = "";
  const h1Match = content.match(/^#\s+(.+)\n?/);
  if (h1Match) {
    h1 = plainText(h1Match[1]);
    content = content.slice(h1Match[0].length).replace(/^\n+/, "");
  }

  let paragraph = "";
  const paragraphMatch = content.match(/(?:^|\n\n)([^\n#][\s\S]*?)(?:\n\n|$)/);
  if (paragraphMatch) {
    paragraph = plainText(paragraphMatch[1]);
  }

  const title = data.title || h1 || entry.title;
  const description = clampDescription(data.description || paragraph || `${title} documentation.`);
  const contentWithoutTitle = content.replace(/^\n+/, "");

  const frontmatter = [
    "---",
    `title: ${JSON.stringify(title)}`,
    `description: ${JSON.stringify(description)}`,
    `source: ${JSON.stringify(entry.file)}`,
    `group: ${JSON.stringify(entry.group)}`,
    `order: ${entry.order}`,
    "---",
    "",
    "",
  ].join("\n");

  // Shiki has no built-in "gitignore" grammar; render those fences as plain text.
  const contentForSite = contentWithoutTitle.replace(
    /^(\s*)(```+|~~~+)gitignore\s*$/gm,
    "$1$2text",
  );

  return {
    title,
    description,
    markdown: frontmatter + rewriteLinks(contentForSite).trimEnd() + "\n",
    body: contentWithoutTitle,
  };
}

function rewriteHref(href) {
  if (!href) return href;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) return href;

  const hashIndex = href.indexOf("#");
  const pathPart = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : href.slice(hashIndex);

  if (pathPart.toLowerCase().endsWith(".md")) {
    const fileName = pathPart.split("/").pop() || "";
    const target = FILE_TO_ENTRY.get(fileName.toLowerCase());
    if (target) return `${BASE}/docs/${target.slug}/${hash}`;

    // The target is allowlisted but not published yet: send readers to the
    // "Still being written" list instead of an internal 404.
    if (ALLOWLIST_BY_FILE.has(fileName.toLowerCase())) {
      return `${BASE}/docs/#planned`;
    }

    // Resolve other repository Markdown into a GitHub blob URL.
    const repoPath = path.posix.normalize(path.posix.join("docs", pathPart)).replace(/^\.\.\//, "");
    const encodedPath = repoPath
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    return `${REPO_URL}/blob/dev/${encodedPath}${hash}`;
  }

  if (pathPart.startsWith("/")) {
    if (pathPart === BASE || pathPart.startsWith(`${BASE}/`)) return href;
    return `${BASE}${pathPart}${hash}`;
  }

  return href;
}

function rewriteImageHref(href) {
  if (!href) return href;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) return href;

  const hashIndex = href.indexOf("#");
  const pathPart = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : href.slice(hashIndex);

  // Repository docs keep images in docs/assets/. They are copied to the site's
  // public directory and referenced through the Pages base path.
  const assetMatch = pathPart.match(/(?:^|\/)(assets\/[A-Za-z0-9._/-]+)$/);
  if (assetMatch) {
    return `${BASE}/docs/${assetMatch[1]}${hash}`;
  }

  if (pathPart.startsWith("/")) {
    if (pathPart === BASE || pathPart.startsWith(`${BASE}/`)) return href;
    return `${BASE}${pathPart}${hash}`;
  }

  return href;
}

function rewriteInlineLinks(line) {
  // Leave inline code spans alone; only rewrite the prose between them.
  return line
    .split(/(`[^`]*`)/g)
    .map((segment) => {
      if (segment.startsWith("`")) return segment;
      const withImages = segment.replace(
        /!\[([^\]]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g,
        (_match, alt, href, title = "") => `![${alt}](${rewriteImageHref(href)}${title})`,
      );
      return withImages.replace(
        /\[([^\]]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g,
        (_match, label, href, title = "") => `[${label}](${rewriteHref(href)}${title})`,
      );
    })
    .join("");
}

function rewriteLinks(markdown) {
  let fence = null;
  return markdown
    .split("\n")
    .map((line) => {
      const fenceMatch = line.match(/^\s*(```+|~~~+)/);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (!fence) fence = marker;
        else if (fence === marker) fence = null;
        return line;
      }
      if (fence) return line;
      return rewriteInlineLinks(line);
    })
    .join("\n");
}

function readingMinutes(markdown) {
  const words = plainText(markdown).split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 200));
}

async function prepareTarget(target) {
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(target, { recursive: true });
}

async function copyDocAssets() {
  const imageExtensions = new Set([".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf"]);
  await prepareTarget(DOC_ASSETS_TARGET);

  let entries;
  try {
    entries = await fs.readdir(DOC_ASSETS_SOURCE, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }

  let copied = 0;
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    const extension = path.extname(entry.name).toLowerCase();
    if (!imageExtensions.has(extension)) continue;
    await fs.copyFile(
      path.join(DOC_ASSETS_SOURCE, entry.name),
      path.join(DOC_ASSETS_TARGET, entry.name),
    );
    copied += 1;
  }
  return copied;
}

async function syncDocs() {
  await prepareTarget(DOCS_TARGET);
  await fs.mkdir(GENERATED_DIR, { recursive: true });

  let availableFiles = [];
  try {
    availableFiles = await fs.readdir(DOCS_SOURCE);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    console.warn("[sync-docs] docs/ does not exist; building the empty-docs fallback.");
  }

  const present = new Set(
    availableFiles.filter((file) => file.endsWith(".md")).map((f) => f.toLowerCase()),
  );
  const docs = [];
  const planned = [];

  for (const entry of ALLOWLIST) {
    if (present.has(entry.file.toLowerCase())) {
      FILE_TO_ENTRY.set(entry.file.toLowerCase(), entry);
    }
  }

  for (const entry of ALLOWLIST) {
    if (!present.has(entry.file.toLowerCase())) {
      planned.push({
        slug: entry.slug,
        title: entry.title,
        group: entry.group,
        order: entry.order,
        source: entry.file,
      });
      continue;
    }

    const sourcePath = path.join(DOCS_SOURCE, entry.file);
    const raw = await fs.readFile(sourcePath, "utf8");
    const normalised = normaliseDoc(raw, entry);
    await fs.writeFile(path.join(DOCS_TARGET, `${entry.slug}.md`), normalised.markdown, "utf8");

    docs.push({
      slug: entry.slug,
      title: normalised.title,
      description: normalised.description,
      group: entry.group,
      order: entry.order,
      source: entry.file,
      readingMinutes: readingMinutes(normalised.body),
    });
  }

  const manifest = {
    version: 1,
    groups: GROUPS,
    docs,
    planned,
  };
  await fs.writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const copiedAssets = await copyDocAssets();
  await prepareTarget(CHANGELOG_TARGET);
  let changelog = false;
  try {
    const rawChangelog = await fs.readFile(CHANGELOG_SOURCE, "utf8");
    const body = rawChangelog.replace(/^#\s+.*\n+/, "").trim();
    const content = [
      "---",
      'title: "Changelog"',
      'description: "Release history for FigBridge."',
      "fallback: false",
      "---",
      "",
      rewriteLinks(body),
      "",
    ].join("\n");
    await fs.writeFile(path.join(CHANGELOG_TARGET, "changelog.md"), content, "utf8");
    changelog = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    // Keep the collection non-empty so the page can render its honest fallback
    // without a content-loader warning or a missing-collection error.
    const content = [
      "---",
      'title: "Changelog"',
      'description: "Release history for FigBridge."',
      "fallback: true",
      "---",
      "",
      "_The repository does not have a CHANGELOG.md yet._",
      "",
    ].join("\n");
    await fs.writeFile(path.join(CHANGELOG_TARGET, "changelog.md"), content, "utf8");
  }

  console.log(
    `[sync-docs] ${docs.length} doc(s) copied${planned.length ? `, ${planned.length} planned` : ""}; ${copiedAssets} asset(s); changelog: ${changelog ? "copied" : "fallback"}.`,
  );
}

try {
  await syncDocs();
} catch (error) {
  console.error("[sync-docs] Failed to prepare documentation.");
  console.error(error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
}
