import type { PluginDocumentDescriptor, ScreenInfo, SectionInfo } from "@figbridge/shared";

export const DOCUMENT_ID = "doc_0123456789abcdef";

export function sampleDocument(
  overrides: Partial<PluginDocumentDescriptor> = {},
): PluginDocumentDescriptor {
  return {
    localId: DOCUMENT_ID,
    name: "Test Document",
    pageCount: 2,
    pages: [
      { id: "0:1", name: "01 Light", index: 0, isCurrent: true },
      { id: "0:2", name: "02 Dark", index: 1 },
    ],
    currentPageId: "0:1",
    currentPageName: "01 Light",
    ...overrides,
  };
}

export const PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

export const SVG_BYTES = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
);

export const DESIGN_JSON = {
  id: "3:106",
  name: "Home",
  type: "FRAME",
  children: [{ id: "3:107", name: "Title", type: "TEXT", characters: "Hello" }],
};

export const SUPPLEMENT_JSON = {
  schemaVersion: 1,
  nodeId: "3:106",
  styleMap: {},
  unsupported: [],
};

export const SUMMARY = {
  id: "3:106",
  name: "Home",
  type: "FRAME",
  width: 390,
  height: 844,
};

export const SCREENS: ScreenInfo[] = [
  {
    id: "3:106",
    name: "Home",
    type: "FRAME",
    pageId: "0:1",
    pageName: "01 Light",
    width: 390,
    height: 844,
    x: 0,
    y: 0,
    path: ["01 Light", "Screens", "Home"],
    childCount: 2,
  },
  {
    id: "3:200",
    name: "Settings",
    type: "FRAME",
    pageId: "0:1",
    pageName: "01 Light",
    width: 390,
    height: 844,
    x: 400,
    y: 0,
    path: ["01 Light", "Screens", "Settings"],
  },
];

export const SECTIONS: SectionInfo[] = [
  {
    id: "4:1",
    name: "Onboarding",
    type: "SECTION",
    pageId: "0:1",
    pageName: "01 Light",
    path: ["01 Light", "Onboarding"],
  },
];

export function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}
