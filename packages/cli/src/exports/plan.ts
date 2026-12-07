import picomatch from "picomatch";
import {
  DEFAULT_EXPORT_FORMATS,
  DEFAULT_PNG_SCALE,
  EXPORT_FORMATS,
  type ExportFormat,
  type ExportOptions,
  type ExportProfile,
  type ExportProfileCategory,
  type ScreenInfo,
} from "@figbridge/shared";
import { screenDirectoryName, slugify } from "@figbridge/shared/node";

export interface PlanPage {
  pageId: string;
  pageName: string;
  pageIndex: number;
  screens: ScreenInfo[];
}

export interface PlanOptions {
  pages: PlanPage[];
  documentName?: string;
  profile?: ExportProfile;
  include?: string[];
  exclude?: string[];
  formats?: ExportFormat[];
  pngScale?: number;
  assetStrategy?: "images" | "icons" | "all";
}

export interface PlannedScreen {
  id: string;
  nodeId: string;
  name: string;
  pageId: string;
  pageName: string;
  category?: string;
  categoryLabel?: string;
  theme?: string;
  device?: string;
  index: number;
  categoryIndex?: number;
  dir: string;
  formats: ExportFormat[];
  options: ExportOptions;
}

export interface ExpectedCount {
  id: string;
  label: string;
  expected: number;
  actual: number;
  ok: boolean;
}

export interface ExportPlan {
  items: PlannedScreen[];
  warnings: string[];
  expected: ExpectedCount[];
  profileName?: string;
  documentName?: string;
  categoryCounts: Record<string, number>;
}

const GLOB_CHARS = /[*?[\]{}()!+@]/;
const MAX_WARNINGS = 200;
const FORMAT_SET: ReadonlySet<string> = new Set(EXPORT_FORMATS);

function hasGlob(pattern: string): boolean {
  return GLOB_CHARS.test(pattern);
}

export function matchesPattern(value: string, pattern: string): boolean {
  if (pattern.length === 0) return false;
  if (hasGlob(pattern)) {
    try {
      return picomatch.isMatch(value, pattern, { nocase: true, dot: true, bash: true });
    } catch {
      return value.toLowerCase().includes(pattern.toLowerCase());
    }
  }
  return value.toLowerCase().includes(pattern.toLowerCase());
}

export function matchesAny(
  values: ReadonlyArray<string | undefined>,
  patterns: ReadonlyArray<string>,
): boolean {
  if (patterns.length === 0) return false;
  return patterns.some((pattern) =>
    values.some((value) => value !== undefined && matchesPattern(value, pattern)),
  );
}

function screenValues(screen: ScreenInfo): string[] {
  // Category and name filters intentionally use the screen's own name/id/type.
  // Page names and ancestor paths are not screen names: "…interactive prototype"
  // and "…tablet & landscape" otherwise exclude legitimate screens.
  return [screen.name, screen.id, screen.type].filter((value) => value.length > 0);
}

function pageValues(page: PlanPage): string[] {
  return [page.pageName, page.pageId];
}

function normalizeFormats(
  input: ReadonlyArray<string> | undefined,
  fallback: ReadonlyArray<ExportFormat>,
): ExportFormat[] {
  const source = input !== undefined && input.length > 0 ? input : fallback;
  const requested = source.filter((format): format is ExportFormat => FORMAT_SET.has(format));
  const effective = requested.length > 0 ? requested : [...fallback];
  return [...new Set<ExportFormat>(["json", ...effective])];
}

function categoryMatches(
  category: ExportProfileCategory,
  screen: ScreenInfo,
  page: PlanPage,
): boolean {
  if (category.page !== undefined && !matchesAny(pageValues(page), [category.page])) {
    return false;
  }
  const values = screenValues(screen);
  if (category.include !== undefined && category.include.length > 0) {
    if (!matchesAny(values, category.include)) return false;
  }
  if (category.exclude !== undefined && category.exclude.length > 0) {
    if (matchesAny(values, category.exclude)) return false;
  }
  return true;
}

function buildOptions(input: {
  formats: ExportFormat[];
  pngScale?: number;
  assetStrategy?: "images" | "icons" | "all";
  defaults?: ExportOptions;
}): ExportOptions {
  const options: ExportOptions = {
    includeSupplement: true,
    ...(input.defaults ?? {}),
  };
  // Figma's Plugin API exposes no JPG quality setting, so never forward one.
  delete options.jpgQuality;
  if (input.formats.includes("png")) {
    options.pngScale = input.pngScale ?? input.defaults?.pngScale ?? DEFAULT_PNG_SCALE;
  }
  if (input.formats.includes("assets")) {
    options.assetStrategy = input.assetStrategy ?? input.defaults?.assetStrategy ?? "images";
  }
  return options;
}

function uniqueCategories(
  categories: ReadonlyArray<ExportProfileCategory>,
  warnings: string[],
): ExportProfileCategory[] {
  const seen = new Set<string>();
  const output: ExportProfileCategory[] = [];
  for (const category of categories) {
    if (seen.has(category.id)) {
      warnings.push(
        `Profile category "${category.id}" is declared more than once; the first definition wins.`,
      );
      continue;
    }
    seen.add(category.id);
    output.push(category);
  }
  return output;
}

function stableItemId(category: string | undefined, nodeId: string, used: Set<string>): string {
  const nodePart = nodeId.replace(/[^A-Za-z0-9_-]/g, "-");
  const prefix = category === undefined ? "" : `${slugify(category, { maxLength: 32 })}--`;
  let candidate = `${prefix}node-${nodePart}`;
  if (candidate.length > 128) candidate = candidate.slice(0, 128);
  if (!/^[A-Za-z0-9]/.test(candidate)) candidate = `n-${candidate}`.slice(0, 128);
  let suffix = 2;
  while (used.has(candidate)) {
    const extra = `-${suffix}`;
    candidate = `${candidate.slice(0, 128 - extra.length)}${extra}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Builds a deterministic export plan: page order, then screen order.
 * Screen numbers are global; profile categories also get their own sequence.
 */
export function buildExportPlan(options: PlanOptions): ExportPlan {
  const warnings: string[] = [];
  let suppressed = 0;
  const warn = (message: string): void => {
    if (warnings.length < MAX_WARNINGS) warnings.push(message);
    else suppressed += 1;
  };

  const profile = options.profile;
  const categories = profile === undefined ? [] : uniqueCategories(profile.categories, warnings);
  const categoryIds = new Set(categories.map((category) => category.id));
  const categoryIndexes = new Map<string, number>();
  const categoryCounts: Record<string, number> = {};
  const usedIds = new Set<string>();
  const usedDirs = new Set<string>();
  const seenNodes = new Set<string>();
  const items: PlannedScreen[] = [];

  const excludedPages = profile?.exclude?.pages ?? [];
  const nameExcludes = [...(profile?.exclude?.namePatterns ?? []), ...(options.exclude ?? [])];
  const excludedTypes = new Set(
    (profile?.exclude?.nodeTypes ?? []).map((type) => type.toUpperCase()),
  );

  const pages = [...options.pages].sort((left, right) => left.pageIndex - right.pageIndex);
  for (const page of pages) {
    if (matchesAny(pageValues(page), excludedPages)) continue;
    for (const screen of page.screens) {
      if (excludedTypes.has(screen.type.toUpperCase())) continue;
      if (matchesAny(screenValues(screen), nameExcludes)) continue;
      if (
        options.include !== undefined &&
        options.include.length > 0 &&
        !matchesAny(screenValues(screen), options.include)
      ) {
        continue;
      }
      if (seenNodes.has(screen.id)) {
        warn(`Screen node ${screen.id} appears more than once and was exported once.`);
        continue;
      }

      let category: ExportProfileCategory | undefined;
      if (categories.length > 0) {
        category = categories.find((candidate) => categoryMatches(candidate, screen, page));
        if (category === undefined) {
          warn(
            `Screen "${screen.name}" (${screen.id}) did not match any profile category; skipped.`,
          );
          continue;
        }
      }

      const formats = normalizeFormats(
        category?.formats,
        options.formats ?? DEFAULT_EXPORT_FORMATS,
      );
      const globalIndex = items.length + 1;
      let categoryIndex: number | undefined;
      if (category !== undefined) {
        const next = (categoryIndexes.get(category.id) ?? 0) + 1;
        categoryIndexes.set(category.id, next);
        categoryCounts[category.id] = next;
        categoryIndex = next;
      }

      const leaf = screenDirectoryName(globalIndex, screen.name, screen.id);
      const categoryDir =
        category?.output === undefined
          ? category === undefined
            ? undefined
            : slugify(category.id, { maxLength: 40 })
          : category.output
              .split("/")
              .map((segment) => slugify(segment, { maxLength: 40 }))
              .filter((segment) => segment.length > 0)
              .join("/");
      const candidateDir =
        category === undefined || categoryDir === undefined || categoryDir.length === 0
          ? leaf
          : `${categoryDir}/${leaf}`;
      let dir = candidateDir;
      let duplicate = 2;
      while (usedDirs.has(dir)) {
        dir = `${candidateDir}-${duplicate}`;
        duplicate += 1;
      }
      usedDirs.add(dir);

      seenNodes.add(screen.id);
      items.push({
        id: stableItemId(category?.id, screen.id, usedIds),
        nodeId: screen.id,
        name: screen.name,
        pageId: page.pageId,
        pageName: page.pageName,
        ...(category === undefined
          ? {}
          : { category: category.id, categoryLabel: category.label ?? category.id }),
        ...(category?.theme === undefined ? {} : { theme: category.theme }),
        ...(category?.device === undefined ? {} : { device: category.device }),
        index: globalIndex,
        ...(categoryIndex === undefined ? {} : { categoryIndex }),
        dir,
        formats,
        options: buildOptions({
          formats,
          ...(options.pngScale === undefined && category?.pngScale === undefined
            ? {}
            : { pngScale: category?.pngScale ?? options.pngScale }),
          ...(options.assetStrategy === undefined ? {} : { assetStrategy: options.assetStrategy }),
          ...(profile?.defaults === undefined ? {} : { defaults: profile.defaults }),
        }),
      });
    }
  }

  if (profile?.documentNameHint !== undefined && options.documentName !== undefined) {
    if (
      profile.documentNameHint.trim().toLowerCase() !== options.documentName.trim().toLowerCase()
    ) {
      warn(
        `Profile documentNameHint is "${profile.documentNameHint}" but the live document is "${options.documentName}".`,
      );
    }
  }
  if (profile?.output?.screenDir !== undefined) {
    warn(
      "Profile output.screenDir is not applied in v0.0.1; FigBridge uses its stable screen directory names.",
    );
  }

  const expected: ExpectedCount[] = [];
  if (profile?.expected !== undefined) {
    for (const [id, count] of Object.entries(profile.expected)) {
      if (!categoryIds.has(id)) {
        warn(`Profile expected count references unknown category "${id}".`);
      }
      const actual = categoryCounts[id] ?? 0;
      expected.push({
        id,
        label: categories.find((category) => category.id === id)?.label ?? id,
        expected: count,
        actual,
        ok: actual === count,
      });
      if (actual !== count) {
        warn(`Category "${id}" expected ${count} screen(s) but ${actual} matched.`);
      }
    }
  }

  if (suppressed > 0) {
    warnings.push(`${suppressed} additional planning warnings were suppressed.`);
  }

  return {
    items,
    warnings,
    expected,
    categoryCounts,
    ...(profile === undefined ? {} : { profileName: profile.name }),
    ...(options.documentName === undefined ? {} : { documentName: options.documentName }),
  };
}
