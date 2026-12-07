import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { once } from "node:events";
import { finished } from "node:stream/promises";
import type { Readable } from "node:stream";
import { BridgeError } from "@figbridge/shared";

export interface StreamedArtifact {
  tempPath: string;
  size: number;
  sha256: string;
}

/**
 * Streams a raw request body into a temporary file while hashing it.
 *
 * The byte cap is enforced here rather than trusting `Content-Length`: a client
 * may lie or use chunked encoding. The temporary file is always removed when
 * the stream fails or exceeds the cap.
 */
export async function receiveArtifactStream(
  source: Readable,
  target: string,
  maxBytes: number,
): Promise<StreamedArtifact> {
  const output = createWriteStream(target, { flags: "wx", mode: 0o600 });
  const completion = finished(output);
  // Attach a no-op handler so an early failure cannot surface as an unhandled
  // rejection before the loop observes it.
  completion.catch(() => undefined);

  const hash = createHash("sha256");
  let size = 0;

  try {
    for await (const chunk of source) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += buffer.byteLength;
      if (size > maxBytes) {
        throw new BridgeError("BODY_TOO_LARGE", `Artifact exceeds the ${maxBytes} byte limit.`, {
          details: { maxBytes },
        });
      }
      hash.update(buffer);
      if (!output.write(buffer)) {
        await once(output, "drain");
      }
    }
    output.end();
    await completion;
  } catch (error) {
    output.destroy();
    source.destroy();
    await fs.rm(target, { force: true }).catch(() => undefined);
    if (error instanceof BridgeError) throw error;
    throw new BridgeError("BAD_REQUEST", "The artifact upload stream failed.", { cause: error });
  }

  return { tempPath: target, size, sha256: hash.digest("hex") };
}
