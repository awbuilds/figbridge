export function formatProgressLine(label: string, current: number, total: number): string {
  const width = 20;
  const ratio = total > 0 ? Math.min(1, Math.max(0, current / total)) : 0;
  const filled = Math.round(width * ratio);
  const bar = `${"#".repeat(filled)}${".".repeat(width - filled)}`;
  return `${label} [${bar}] ${current}/${total}`;
}
