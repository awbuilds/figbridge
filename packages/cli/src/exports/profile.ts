import fs from "node:fs/promises";
import { BridgeError, ExportProfileSchema, type ExportProfile } from "@figbridge/shared";
import { resolveUserPath } from "../util/paths.js";

export interface LoadedProfile {
  profile: ExportProfile;
  path: string;
}

export async function loadProfile(inputPath: string, cwd: string): Promise<LoadedProfile> {
  const resolved = resolveUserPath(inputPath, cwd);
  let raw: string;
  try {
    raw = await fs.readFile(resolved, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new BridgeError("VALIDATION_FAILED", `Export profile not found: ${resolved}`, {
        details: { path: resolved },
      });
    }
    throw new BridgeError("INTERNAL", "Failed to read the export profile.", {
      details: { path: resolved },
      cause: error,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new BridgeError("VALIDATION_FAILED", "The export profile is not valid JSON.", {
      details: { path: resolved },
      cause: error,
    });
  }
  const validated = ExportProfileSchema.safeParse(parsed);
  if (!validated.success) {
    throw new BridgeError("VALIDATION_FAILED", "The export profile is invalid.", {
      details: {
        path: resolved,
        issues: validated.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    });
  }
  return { profile: validated.data, path: resolved };
}
