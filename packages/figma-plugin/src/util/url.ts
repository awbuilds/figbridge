/**
 * Server URL normalisation.
 *
 * The URL class is not guaranteed inside the Figma plugin sandbox, so this
 * parser is deliberately self-contained. Only loopback origins are accepted:
 * a session token is never sent to any other host.
 */

import { BridgeError } from "@figbridge/shared";
import { DEFAULT_SERVER_PORT } from "@figbridge/shared";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

interface ParsedServerUrl {
  scheme: string;
  host: string;
  port: string;
}

function parseServerUrl(input: string): ParsedServerUrl {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new BridgeError("BAD_REQUEST", "Enter the FigBridge server URL.", {
      details: { field: "serverUrl" },
    });
  }

  const match = /^(?:([A-Za-z][A-Za-z0-9+.-]*):\/\/)?([^/?#]+)([^?#]*)(?:\?[^#]*)?(?:#.*)?$/.exec(
    trimmed,
  );
  if (!match) {
    throw new BridgeError("BAD_REQUEST", "The server URL is not a valid URL.", {
      details: { field: "serverUrl" },
    });
  }

  const schemeRaw = match[1];
  const authority = match[2] ?? "";
  const path = match[3] ?? "";
  const scheme = (schemeRaw ?? "http").toLowerCase();

  if (scheme !== "http" && scheme !== "https") {
    throw new BridgeError("BAD_REQUEST", "The server URL must use http or https.", {
      details: { field: "serverUrl", scheme },
    });
  }
  if (authority.includes("@")) {
    throw new BridgeError("FORBIDDEN", "The server URL must not contain credentials.", {
      details: { field: "serverUrl" },
    });
  }
  if (path !== "" && path !== "/") {
    throw new BridgeError("BAD_REQUEST", "The server URL must not contain a path.", {
      details: { field: "serverUrl", path },
    });
  }

  let host: string;
  let port = String(DEFAULT_SERVER_PORT);

  if (authority.startsWith("[")) {
    const end = authority.indexOf("]");
    if (end < 0) {
      throw new BridgeError("BAD_REQUEST", "The server URL has an invalid IPv6 host.", {
        details: { field: "serverUrl" },
      });
    }
    host = authority.slice(1, end);
    const rest = authority.slice(end + 1);
    if (rest.startsWith(":")) port = rest.slice(1);
    else if (rest !== "") {
      throw new BridgeError("BAD_REQUEST", "The server URL has an invalid host.", {
        details: { field: "serverUrl" },
      });
    }
  } else {
    const colon = authority.lastIndexOf(":");
    const hostPart = colon >= 0 ? authority.slice(0, colon) : authority;
    const portPart = colon >= 0 ? authority.slice(colon + 1) : undefined;
    host = hostPart;
    if (portPart !== undefined && portPart.length > 0) port = portPart;
  }

  if (!/^[0-9]{1,5}$/.test(port)) {
    throw new BridgeError("BAD_REQUEST", "The server URL has an invalid port.", {
      details: { field: "serverUrl", port },
    });
  }
  const portNumber = Number.parseInt(port, 10);
  if (portNumber < 1 || portNumber > 65_535) {
    throw new BridgeError("BAD_REQUEST", "The server URL port is out of range.", {
      details: { field: "serverUrl", port },
    });
  }

  return { scheme, host: host.toLowerCase(), port: String(portNumber) };
}

export function normalizeServerUrl(input: string): string {
  const parsed = parseServerUrl(input);
  if (!LOOPBACK_HOSTS.has(parsed.host)) {
    throw new BridgeError(
      "FORBIDDEN",
      "FigBridge only connects to this computer (127.0.0.1, ::1 or localhost).",
      { details: { field: "serverUrl", host: parsed.host } },
    );
  }
  const host = parsed.host === "::1" ? "[::1]" : parsed.host;
  return `${parsed.scheme}://${host}:${parsed.port}`;
}

export function isLoopbackServerUrl(value: string): boolean {
  try {
    normalizeServerUrl(value);
    return true;
  } catch {
    return false;
  }
}
