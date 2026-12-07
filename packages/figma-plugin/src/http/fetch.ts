/**
 * Figma's plugin sandbox provides a fetch implementation that is close to the
 * browser API but is not typed with AbortSignal. This module isolates the cast
 * and the optional AbortController so only one file knows about it.
 */

import { BridgeError } from "@figbridge/shared";

export interface RawFetchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface RawFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  signal?: AbortSignal;
}

export type RawFetch = (url: string, init?: RawFetchInit) => Promise<RawFetchResponse>;

export class CancelledError extends Error {
  constructor(message = "Operation cancelled.") {
    super(message);
    this.name = "CancelledError";
  }
}

export function isCancelledError(error: unknown): error is CancelledError {
  return error instanceof CancelledError;
}

export function resolveFetch(): RawFetch {
  const candidate = (globalThis as { fetch?: unknown }).fetch;
  if (typeof candidate !== "function") {
    throw new BridgeError("SERVER_UNAVAILABLE", "This Figma host does not provide fetch.", {
      retryable: false,
      details: { stage: "fetch" },
    });
  }
  return candidate as RawFetch;
}

export interface AbortHandle {
  signal?: AbortSignal;
  abort(): void;
}

export function createAbortHandle(): AbortHandle {
  if (typeof AbortController === "function") {
    const controller = new AbortController();
    return { signal: controller.signal, abort: () => controller.abort() };
  }
  return { abort: () => undefined };
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Unknown error";
}
