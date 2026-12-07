import { computeLocalDocumentId, VERSION } from "@figbridge/shared";
import type {
  FigmaDocumentInfo,
  NodeRef,
  PageRef,
  PluginDocumentDescriptor,
} from "@figbridge/shared";
import type { PluginEnv } from "../env";
import { toNodeRef } from "./node-summary";

export function readPages(env: PluginEnv): PageRef[] {
  const currentPageId = env.currentPage.id;
  return env.root.children.map((page, index) => {
    const ref: PageRef = {
      id: page.id,
      name: page.name,
      index,
      isCurrent: page.id === currentPageId,
    };
    return ref;
  });
}

export function buildDocumentDescriptor(env: PluginEnv): PluginDocumentDescriptor {
  const pages = readPages(env);
  const currentPage = env.currentPage;
  const descriptor: PluginDocumentDescriptor = {
    localId: computeLocalDocumentId(
      env.root.name,
      pages.map((page) => page.id),
    ),
    name: env.root.name,
    pageCount: pages.length,
    pages,
    currentPageId: currentPage.id,
    currentPageName: currentPage.name,
  };
  if (env.fileKey !== undefined) descriptor.fileKey = env.fileKey;
  return descriptor;
}

export function readSelection(env: PluginEnv): NodeRef[] {
  return env.currentPage.selection.map((node) => toNodeRef(node));
}

export function buildDocumentInfo(env: PluginEnv, pluginVersion = VERSION): FigmaDocumentInfo {
  const descriptor = buildDocumentDescriptor(env);
  const info: FigmaDocumentInfo = {
    ...descriptor,
    editorType: env.editorType,
    selection: readSelection(env),
    pluginVersion,
  };
  return info;
}
