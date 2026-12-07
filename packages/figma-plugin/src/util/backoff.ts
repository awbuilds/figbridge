import { RECONNECT_BACKOFF_MS } from "../constants";
import { jitter } from "./sleep";

/**
 * Bounded exponential backoff with jitter: 1s, 2s, 4s, 8s, 15s.
 * Attempt numbers start at 1.
 */
export function computeBackoffDelay(attempt: number, random: () => number): number {
  const index = Math.min(Math.max(attempt - 1, 0), RECONNECT_BACKOFF_MS.length - 1);
  const base = RECONNECT_BACKOFF_MS[index] ?? RECONNECT_BACKOFF_MS[0];
  return jitter(base, random);
}
