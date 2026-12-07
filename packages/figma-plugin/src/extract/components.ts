import type { ComponentInfo, ComponentsPayload } from "@figbridge/shared";
import type { PluginEnv } from "../env";
import { MAX_PAGE_COMPONENTS } from "../constants";
import { collectPageComponents, findPageById } from "./screens";

/**
 * Collect components. With a page id only that page is loaded; without one each
 * page is loaded in turn (never the whole document at once).
 */
export async function collectComponents(
  env: PluginEnv,
  pageId?: string,
): Promise<ComponentsPayload> {
  const pages = pageId === undefined ? [...env.root.children] : [findPageById(env, pageId)];
  const components: ComponentInfo[] = [];
  const unsupported: string[] = [];

  for (const page of pages) {
    if (components.length >= MAX_PAGE_COMPONENTS) {
      unsupported.push(
        `Component listing stopped at ${MAX_PAGE_COMPONENTS} entries; later pages were not scanned.`,
      );
      break;
    }
    const remaining = MAX_PAGE_COMPONENTS - components.length;
    const pageComponents = await collectPageComponents(page, remaining);
    components.push(...pageComponents);
  }

  unsupported.push(
    "Only local components are enumerated. Remote library components are referenced by id and are not resolved by the Plugin API.",
  );

  return { components, unsupported };
}
