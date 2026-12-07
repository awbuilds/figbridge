import { BridgeError, DEFAULT_SERVER_URL } from "@figbridge/shared";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return LOOPBACK_HOSTS.has(normalized) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized);
}

/**
 * Accepts only a loopback HTTP(S) origin. FigBridge never talks to a remote
 * server, so a non-loopback value is a configuration error rather than a
 * warning.
 */
export function normalizeServerUrl(input: string | undefined): string {
  const candidate = (input ?? "").trim() || DEFAULT_SERVER_URL;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new BridgeError("VALIDATION_FAILED", `Invalid server URL "${candidate}".`, {
      details: { server: candidate },
    });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BridgeError("VALIDATION_FAILED", "The FigBridge server URL must use http or https.", {
      details: { server: candidate },
    });
  }
  if (!isLoopbackHostname(url.hostname)) {
    throw new BridgeError(
      "VALIDATION_FAILED",
      `Refusing to use ${url.hostname}: FigBridge is loopback-only (127.0.0.1, localhost or ::1).`,
      { details: { server: candidate } },
    );
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new BridgeError(
      "VALIDATION_FAILED",
      "The FigBridge server URL must not contain credentials.",
      {
        details: { server: candidate },
      },
    );
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new BridgeError(
      "VALIDATION_FAILED",
      "The FigBridge server URL must not contain a path.",
      {
        details: { server: candidate },
      },
    );
  }
  return url.origin;
}

export function hostForUrl(baseUrl: string): string {
  return new URL(baseUrl).hostname.replace(/^\[|\]$/g, "");
}

export function portForUrl(baseUrl: string): number {
  const url = new URL(baseUrl);
  return url.port.length > 0 ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
}
