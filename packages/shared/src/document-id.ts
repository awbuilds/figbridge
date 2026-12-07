/**
 * Stable local document identity.
 *
 * Ordinary Figma development plugins do not receive `figma.fileKey`
 * (that property is restricted to private organisation plugins), so FigBridge
 * derives a local identity from the document name and the page IDs. Page IDs
 * are stable for the lifetime of a Figma file and cheap to read without
 * loading any page contents.
 *
 * This identifier is intentionally local and is never presented as a Figma
 * file key.
 */

import { DOCUMENT_ID_PATTERN } from "./constants.js";

function fnv1a(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function computeLocalDocumentId(documentName: string, pageIds: readonly string[]): string {
  const input = `${documentName}\u0000${pageIds.join("\u0000")}`;
  const first = fnv1a(input, 0x811c9dc5);
  const second = fnv1a(input, 0x9e3779b9);
  return `doc_${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0")}`;
}

export function isDocumentId(value: string): boolean {
  return DOCUMENT_ID_PATTERN.test(value);
}
