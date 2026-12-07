import meta from "../../site.json";

export const SITE: string = meta.site;
export const BASE: string = meta.base;
export const REPO_URL: string = meta.repo;
export const VERSION: string = meta.version;
export const PROTOCOL_VERSION: number = meta.protocolVersion;

const NORMALISED_BASE = BASE.replace(/\/+$/, "");

/**
 * Prefix a root-relative path with the GitHub Pages base path.
 * Leaves absolute URLs, hashes and mail links untouched.
 */
export function withBase(path: string): string {
  if (!path) return NORMALISED_BASE + "/";
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//") || path.startsWith("#")) {
    return path;
  }
  const normalised = path.startsWith("/") ? path : `/${path}`;
  if (normalised === NORMALISED_BASE || normalised.startsWith(`${NORMALISED_BASE}/`)) {
    return normalised;
  }
  return `${NORMALISED_BASE}${normalised}`;
}

/** Absolute URL for canonical, OG and sitemap-adjacent metadata. */
export function absoluteUrl(path: string): string {
  return new URL(withBase(path), SITE).toString();
}

/** Canonical URL for the current Astro request path (already includes base in builds). */
export function canonicalUrl(pathname: string): string {
  if (pathname === NORMALISED_BASE || pathname.startsWith(`${NORMALISED_BASE}/`)) {
    return new URL(pathname, SITE).toString();
  }
  return absoluteUrl(pathname);
}

export function githubUrl(path = ""): string {
  return `${REPO_URL}${path}`;
}

export function editUrl(source: string): string {
  return `${REPO_URL}/blob/dev/docs/${encodeURIComponent(source)}`;
}

export function formatDocTitle(title: string): string {
  return title === "FigBridge" ? title : `${title} — FigBridge`;
}

export const DOCS_ROOT = withBase("/docs/");
export const HOME_URL = withBase("/");
