/** Minimal logger. Tokens, pairing codes and design payloads are never logged. */

export function logError(context: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[figbridge] ${context}: ${message}`);
}

export function logInfo(context: string, message: string): void {
  console.log(`[figbridge] ${context}: ${message}`);
}
