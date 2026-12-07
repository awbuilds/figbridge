import { BridgeError } from "@figbridge/shared";

/** Race a promise against a timeout. The timeout is enforced even if fetch ignores AbortSignal. */
export async function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  onTimeout: () => void,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      onTimeout();
      reject(
        new BridgeError(
          "SERVER_UNAVAILABLE",
          `The FigBridge server did not respond in time (${label}).`,
          {
            retryable: true,
            details: { stage: label, timeoutMs },
          },
        ),
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation, timeout]);
  } catch (error) {
    if (timedOut) throw error;
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
