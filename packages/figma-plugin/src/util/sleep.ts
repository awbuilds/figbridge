/** Timer helpers. The plugin sandbox supports setTimeout/clearTimeout. */

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function jitter(baseMs: number, random: () => number): number {
  const factor = 0.85 + random() * 0.3;
  return Math.round(baseMs * factor);
}
