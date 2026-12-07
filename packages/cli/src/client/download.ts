import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { BridgeError, MAX_ARTIFACT_BYTES } from "@figbridge/shared";
import { ensureDirectory } from "../util/paths.js";

export interface DownloadResult {
  path: string;
  size: number;
  sha256: string;
  mime?: string;
}

export interface DownloadOptions {
  expectedSha256?: string;
  maxBytes?: number;
  mode?: number;
}

/**
 * Streams a response body into a temporary file in the target directory,
 * verifies its SHA-256 digest, then renames it into place. The body is never
 * buffered in memory and a failed download never leaves a valid-looking file.
 */
export async function streamResponseToFile(
  response: Response,
  target: string,
  options: DownloadOptions = {},
): Promise<DownloadResult> {
  const dir = path.dirname(target);
  await ensureDirectory(dir);
  const maxBytes = options.maxBytes ?? MAX_ARTIFACT_BYTES;
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new BridgeError("BODY_TOO_LARGE", `Artifact is larger than the ${maxBytes} byte limit.`, {
      details: { declared, maxBytes },
    });
  }
  if (response.body === null) {
    throw new BridgeError("INTERNAL", "The server returned an empty artifact body.");
  }

  const temp = path.join(dir, `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  const handle = await fs.open(temp, "wx", options.mode ?? 0o644);
  const hash = createHash("sha256");
  let size = 0;
  try {
    const body = response.body as unknown as AsyncIterable<Uint8Array>;
    for await (const chunk of body) {
      const buffer = Buffer.from(chunk);
      size += buffer.byteLength;
      if (size > maxBytes) {
        throw new BridgeError(
          "BODY_TOO_LARGE",
          `Artifact is larger than the ${maxBytes} byte limit.`,
          {
            details: { maxBytes },
          },
        );
      }
      hash.update(buffer);
      await handle.write(buffer);
    }
    await handle.sync();
    await handle.close();
    const digest = hash.digest("hex");
    const expected =
      options.expectedSha256 ?? response.headers.get("x-figbridge-sha256") ?? undefined;
    if (expected !== undefined && expected.length > 0 && expected !== digest) {
      throw new BridgeError(
        "EXPORT_FAILED",
        "Downloaded artifact checksum does not match the server digest.",
        {
          details: { expected, actual: digest },
        },
      );
    }
    try {
      await fs.chmod(temp, options.mode ?? 0o644);
    } catch {
      // Best effort on filesystems without POSIX permissions.
    }
    await fs.rename(temp, target);
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim();
    return {
      path: target,
      size,
      sha256: digest,
      ...(mime === undefined ? {} : { mime }),
    };
  } catch (error) {
    await handle.close().catch(() => undefined);
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
