import docsManifest from "../generated/docs.json";

export interface DocGroup {
  id: string;
  label: string;
  order: number;
}

export interface DocMeta {
  slug: string;
  title: string;
  description: string;
  group: string;
  order: number;
  source: string;
  readingMinutes: number;
}

export interface PlannedDoc {
  slug: string;
  title: string;
  group: string;
  order: number;
  source: string;
}

export interface DocsManifest {
  version: number;
  groups: DocGroup[];
  docs: DocMeta[];
  planned: PlannedDoc[];
}

const manifest = docsManifest as DocsManifest;

export const groups: DocGroup[] = [...manifest.groups].sort((a, b) => a.order - b.order);
export const docs: DocMeta[] = [...manifest.docs].sort(
  (a, b) => groupOrder(a.group) - groupOrder(b.group) || a.order - b.order,
);
export const planned: PlannedDoc[] = [...manifest.planned].sort(
  (a, b) => groupOrder(a.group) - groupOrder(b.group) || a.order - b.order,
);

export function groupOrder(groupId: string): number {
  return groups.find((group) => group.id === groupId)?.order ?? 999;
}

export function groupLabel(groupId: string): string {
  return groups.find((group) => group.id === groupId)?.label ?? "Reference";
}

export function groupedDocs(items: DocMeta[] = docs): Array<{ group: DocGroup; items: DocMeta[] }> {
  return groups
    .map((group) => ({ group, items: items.filter((item) => item.group === group.id) }))
    .filter((entry) => entry.items.length > 0);
}

export function docNeighbours(slug: string): { previous?: DocMeta; next?: DocMeta } {
  const index = docs.findIndex((doc) => doc.slug === slug);
  if (index === -1) return {};
  return {
    previous: index > 0 ? docs[index - 1] : undefined,
    next: index < docs.length - 1 ? docs[index + 1] : undefined,
  };
}

export function docsHref(slug: string): string {
  return `${import.meta.env.BASE_URL.replace(/\/+$/, "")}/docs/${slug}/`;
}

export const hasDocs = docs.length > 0;
